"""The 3D app's server: planning van moves on live counts, as JSON for the page."""

from datetime import datetime

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient  # noqa: E402

from .test_app import PROFILE, fake_live  # noqa: E402


@pytest.fixture
def calls():
    return {"fetch": 0, "profile": 0}


@pytest.fixture
def clock():
    return {"t": 1000.0}


@pytest.fixture
def tick(clock):
    def advance(seconds):
        clock["t"] += seconds

    return advance


def boom():
    raise RuntimeError("down")


@pytest.fixture
def make_client(calls, clock):
    from rebalancer.app_core import NY
    from rebalancer.web.app import create_app

    def make(fetch=None, profile=None, rates_fn=None):
        def counted_fetch():
            calls["fetch"] += 1
            return (fetch or fake_live)()

        def counted_profile():
            calls["profile"] += 1
            return profile() if profile else PROFILE

        app = create_app(
            fetch_live=counted_fetch,
            load_profile=counted_profile,
            now=lambda: datetime(2026, 10, 20, 8, 0, tzinfo=NY),
            clock=lambda: clock["t"],
            rates_fn=rates_fn,
        )
        return TestClient(app)

    return make


@pytest.fixture
def client(make_client):
    return make_client()


def test_plan_returns_moves_and_stations(client):
    r = client.post(
        "/api/plan", json={"zone": "midtown", "vans": 1, "minutes": 60, "use_model": False}
    )
    assert r.status_code == 200
    body = r.json()
    assert {s["id"] for s in body["stations"]} == {"a", "b"}
    m = body["moves"][0]
    assert (m["from_id"], m["to_id"], m["van"]) == ("b", "a", 1) and m["bikes"] > 0
    assert len(m["from"]) == 2 and m["loaded_by"].count(":") == 1
    assert body["score"]["riders_affected_with_plan"] < body["score"]["riders_affected_no_moves"]
    assert "averages" in body["demand_source"] and body["counts_at"] is None
    assert body["zone"] == "midtown" and body["planned_for"].startswith("2026-10-20T08:00")


@pytest.mark.parametrize("bad", [{"vans": 0}, {"vans": 9}, {"minutes": 45}, {"zone": "mars"}])
def test_plan_rejects_bad_settings(client, calls, bad):
    r = client.post("/api/plan", json=bad)
    assert r.status_code == 422 and calls["fetch"] == 0


def test_same_settings_within_a_minute_reuse_the_plan(client, calls, tick):
    body = {"vans": 1, "use_model": False}
    a = client.post("/api/plan", json=body).json()
    b = client.post("/api/plan", json=body).json()
    assert a == b and calls["fetch"] == 1
    tick(61)
    client.post("/api/plan", json=body)
    assert calls["fetch"] == 2


def test_different_settings_are_planned_separately(client, monkeypatch):
    import rebalancer.web.app as web

    solved = []
    real = web.live_plan
    monkeypatch.setattr(web, "live_plan", lambda *a, **k: solved.append(a[1]) or real(*a, **k))
    client.post("/api/plan", json={"vans": 1, "use_model": False})
    client.post("/api/plan", json={"vans": 2, "use_model": False})
    assert solved == [1, 2]


def test_live_counts_and_averages_are_shared_across_settings(client, calls):
    client.post("/api/plan", json={"vans": 1, "use_model": False})
    client.post("/api/plan", json={"vans": 2, "use_model": False})
    assert calls["fetch"] == 1 and calls["profile"] == 1


def test_plan_when_feed_is_down_says_so(make_client):
    r = make_client(fetch=boom).post("/api/plan", json={})
    assert r.status_code == 503 and "live feed" in r.json()["detail"]


def test_plan_when_averages_are_unavailable_says_so(make_client):
    r = make_client(profile=boom).post("/api/plan", json={})
    assert r.status_code == 503 and "averages" in r.json()["detail"]


def test_zones_lists_every_planning_area(client):
    from rebalancer.planner.run import ZONES

    z = client.get("/api/zones").json()
    assert [x["name"] for x in z] == sorted(ZONES)
    assert z[0]["radius_m"] > 0 and -75 < z[0]["lon"] < -73 and 40 < z[0]["lat"] < 41


def test_plan_without_a_token_says_averages_are_unavailable(make_client):
    def no_token():  # what hub_file does when HF_TOKEN is missing
        raise SystemExit("Set HF_TOKEN, or pass local files")

    r = make_client(profile=no_token).post("/api/plan", json={})
    assert r.status_code == 503 and "averages" in r.json()["detail"]


@pytest.mark.parametrize("failure", [RuntimeError("hub down"), SystemExit("Set HF_TOKEN")])
def test_plan_when_the_planner_fails_says_so(make_client, failure):
    def broken(*_):
        raise failure

    r = make_client(rates_fn=broken).post("/api/plan", json={"use_model": True})
    assert r.status_code == 503 and "plan" in r.json()["detail"]


def test_page_is_served(client):
    r = client.get("/")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    assert "Citi Bike" in r.text


def test_unknown_api_path_is_404(client):
    assert client.get("/api/nope").status_code == 404
