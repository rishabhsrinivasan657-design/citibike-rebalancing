from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from rebalancer.backfill import db, holidays_calendar
from rebalancer.forecast import train
from rebalancer.forecast.predict import DemandModel

NY = ZoneInfo("America/New_York")


def rainy(d: date) -> bool:
    return d.toordinal() % 3 == 0


def days():
    """Weekdays in Jun-Jul 2026 (training) and September 2026 (test)."""
    for start, end in (
        (date(2026, 6, 1), date(2026, 7, 31)),
        (date(2026, 9, 1), date(2026, 9, 30)),
    ):
        d = start
        while d <= end:
            if d.weekday() < 5:
                yield d
            d += timedelta(days=1)


@pytest.fixture(scope="module")
def raw(tmp_path_factory):
    raw = tmp_path_factory.mktemp("raw")
    rides, n = [], 0
    for d in days():
        for k in range(2 if rainy(d) else 10):  # riders avoid the rain at 8am
            t = datetime(d.year, d.month, d.day, 8, 5 * k)
            n += 1
            rides.append(
                {
                    "ride_id": f"r{n}",
                    "started_at": t,
                    "ended_at": t + timedelta(minutes=9),
                    "start_station_id": "1.01",
                    "end_station_id": "1.02",
                }
            )
    for month in sorted({r["started_at"].strftime("%Y-%m") for r in rides}):
        out = raw / "trips" / f"month={month}"
        out.mkdir(parents=True)
        rows = [r for r in rides if r["started_at"].strftime("%Y-%m") == month]
        pq.write_table(pa.Table.from_pylist(rows), out / "trips.parquet")

    hours, precip = [], []
    t = datetime(2026, 5, 31, tzinfo=UTC)
    while t < datetime(2026, 10, 2, tzinfo=UTC):
        hours.append(t)
        precip.append(3.0 if rainy(t.astimezone(NY).date()) else 0.0)
        t += timedelta(hours=1)
    (raw / "weather").mkdir()
    pq.write_table(
        pa.table(
            {
                "time_utc": pa.array(hours, pa.timestamp("s", tz="UTC")),
                "temperature_2m": [20.0] * len(hours),
                "precipitation": precip,
                "snowfall": [0.0] * len(hours),
                "wind_speed_10m": [10.0] * len(hours),
            }
        ),
        raw / "weather" / "forecast.parquet",
    )
    holidays_calendar.backfill(raw, [2026])
    return raw


@pytest.fixture(autouse=True, scope="module")
def small_leaves():
    # The tiny test data has ~60 rows per hour of day; production needs 200 per leaf.
    saved = dict(train.MODEL_PARAMS)
    train.MODEL_PARAMS.update(min_samples_leaf=5)
    yield
    train.MODEL_PARAMS.clear()
    train.MODEL_PARAMS.update(saved)


@pytest.fixture(scope="module")
def con(raw):
    c = db.connect()
    train.build_table(c, raw)
    train.build_capacity(c, None)
    return c


def test_table_has_every_hour_including_zeros(con):
    n, zeros, first, last = con.execute(
        "SELECT count(*), count(*) FILTER (WHERE departures = 0 AND arrivals = 0), "
        "min(hour_local), max(hour_local) FROM station_hour WHERE short_name = '1.01'"
    ).fetchone()
    hours = int((last - first).total_seconds() // 3600) + 1
    assert n == hours and zeros > n * 0.9


def test_rain_comes_from_the_forecast_for_that_local_hour(con):
    d = next(x for x in days() if rainy(x))
    (precip,) = con.execute(
        "SELECT precip_mm FROM station_hour WHERE short_name = '1.01' AND hour_local = ?",
        [datetime(d.year, d.month, d.day, 8)],
    ).fetchone()
    assert precip == 3.0


def test_both_variants_beat_averages_when_weather_matters(con):
    results, chosen, report = train.evaluate(con, sample=10_000_000)
    assert set(results) == {"v1", "v2"} and chosen in results
    for variant in results.values():
        dep = variant["departures"]
        assert dep["model_rush"]["mae"] < dep["averages_rush"]["mae"]
    assert "September 2026 test" in report and f"**Chosen: {chosen}**" in report


@pytest.mark.parametrize("variant", ["v1", "v2"])
def test_saved_model_predicts_less_riding_in_the_rain(con, tmp_path, variant):
    results, _, _ = train.evaluate(con, sample=10_000_000)
    assert train.approved(results[variant])
    train.train_production(con, tmp_path, 10_000_000, variant, results[variant])
    model = DemandModel.load(
        tmp_path / "demand.joblib",
        tmp_path / "profile_features.parquet",
        tmp_path / "profile_dow.parquet",
        tmp_path / "profile_recent.parquet",
    )
    assert model.features == train.VARIANTS[variant]["features"]
    start = datetime(2026, 9, 15, 8, 0)  # a Tuesday
    utc8 = start.replace(tzinfo=NY).astimezone(UTC)
    dry = model.hourly(["1.01"], start, 0, {utc8: (20.0, 0.0, 0.0, 10.0)})["1.01"][8][0]
    wet = model.hourly(["1.01"], start, 0, {utc8: (20.0, 3.0, 0.0, 10.0)})["1.01"][8][0]
    assert dry > 6 and wet < 4


def test_unapproved_model_is_refused(con, tmp_path):
    from rebalancer.forecast.predict import ModelNotApproved

    worse = {
        "departures": {
            "model": {"mae": 2.0},
            "averages": {"mae": 1.5},
            "model_rush": {"mae": 2.0},
            "averages_rush": {"mae": 1.5},
        }
    }
    assert not train.approved(worse) and not train.approved({})
    train.train_production(con, tmp_path, 10_000_000, "v1", worse)
    with pytest.raises(ModelNotApproved):
        DemandModel.load(tmp_path / "demand.joblib", tmp_path / "profile_features.parquet")


def test_daylight_matches_between_training_sql_and_live_python():
    from rebalancer.forecast.predict import daylight_hours

    sql = train.DAYLIGHT_SQL.format(col="DATE '2026-06-21'")
    (from_sql,) = db.connect().execute(f"SELECT {sql}").fetchone()
    assert from_sql == pytest.approx(daylight_hours(date(2026, 6, 21)))
    assert 14.5 < from_sql < 15.5  # NYC midsummer
    assert daylight_hours(date(2026, 9, 15)) == pytest.approx(
        daylight_hours(date(2026, 3, 28)), abs=0.2
    )  # September looks like spring: seen in training


def test_choose_prefers_the_better_approved_variant_and_v1_on_ties():
    def m(model_rush, avg_rush=2.0):
        r = {
            "model": {"mae": 1.0},
            "averages": {"mae": 1.5},
            "model_rush": {"mae": model_rush},
            "averages_rush": {"mae": avg_rush},
        }
        return {"departures": r, "arrivals": r}

    assert train.choose({"v1": m(1.8), "v2": m(1.7)}) == "v2"
    assert train.choose({"v1": m(1.8), "v2": m(1.8)}) == "v1"
    assert train.choose({"v1": m(1.8), "v2": m(2.5)}) == "v1"  # v2 isn't approved
    assert train.choose({"v1": m(2.5)}) is None


def test_recent_rows_weigh_more(con):
    train.build_profiles(con, "w", f"hour_local < '{train.TRAIN_END}'", train.TRAIN_END)
    *_, w = train.matrix(
        con, "w", f"hour_local < '{train.TRAIN_END}'", train.FEATURES_V2, None, train.TRAIN_END, 120
    )
    assert w.max() <= 1.0 and w.min() < 0.8  # June rows count less than late July


def test_weather_fetch_retries_after_a_timeout(monkeypatch):
    import httpx

    from rebalancer.forecast import predict

    monkeypatch.setattr(predict.time, "sleep", lambda s: None)
    calls = []

    def handler(request):
        calls.append(request)
        if len(calls) < 3:
            raise httpx.ConnectTimeout("handshake timed out")
        return httpx.Response(
            200,
            json={
                "hourly": {
                    "time": ["2026-10-20T12:00"],
                    "temperature_2m": [15.0],
                    "precipitation": [0.0],
                    "snowfall": [0.0],
                    "wind_speed_10m": [10.0],
                }
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        weather = predict.fetch_weather(client, date(2026, 10, 20))
    assert len(calls) == 3
    assert list(weather.values()) == [(15.0, 0.0, 0.0, 10.0)]


WEATHER_JSON = {
    "hourly": {
        "time": ["2026-10-20T12:00"],
        "temperature_2m": [15.0],
        "precipitation": [0.0],
        "snowfall": [0.0],
        "wind_speed_10m": [10.0],
    }
}


def weather_service(monkeypatch, answers):
    """A weather service giving these status codes in turn (the last one repeats)."""
    import httpx

    from rebalancer.forecast import predict

    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(answers[min(len(calls), len(answers)) - 1], json=WEATHER_JSON)

    monkeypatch.setattr(predict.time, "sleep", lambda _: None)
    monkeypatch.setattr(predict, "_weather_cache", {}, raising=False)
    return httpx.Client(transport=httpx.MockTransport(handler)), calls


def test_weather_rate_limit_is_reported_as_weather_unavailable(monkeypatch):
    from rebalancer.forecast import predict

    client, _ = weather_service(monkeypatch, [429])
    with pytest.raises(predict.WeatherUnavailable):
        predict.fetch_weather(client, date(2026, 10, 20))


def test_weather_is_reused_for_an_hour(monkeypatch):
    from rebalancer.forecast import predict

    client, calls = weather_service(monkeypatch, [200])
    day = date(2026, 10, 20)
    first = predict.recent_weather(client, day, now=0)
    assert predict.recent_weather(client, day, now=3599) == first
    assert len(calls) == 1
    predict.recent_weather(client, day, now=3601)
    assert len(calls) == 2


def test_weather_is_fetched_separately_for_each_day(monkeypatch):
    from rebalancer.forecast import predict

    client, calls = weather_service(monkeypatch, [200])
    predict.recent_weather(client, date(2026, 10, 20), now=0)
    predict.recent_weather(client, date(2026, 10, 21), now=0)
    assert len(calls) == 2


def test_failed_weather_is_not_asked_again_for_five_minutes(monkeypatch):
    from rebalancer.forecast import predict

    client, calls = weather_service(monkeypatch, [429, 429, 429, 429, 200])
    day = date(2026, 10, 20)
    for now in (0, 299):
        with pytest.raises(predict.WeatherUnavailable):
            predict.recent_weather(client, day, now=now)
    assert len(calls) == 4  # one round of retries, not two
    assert predict.recent_weather(client, day, now=301)
