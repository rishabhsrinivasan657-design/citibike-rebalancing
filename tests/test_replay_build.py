"""Replay builder: street routing and the simulated hour."""

import json
import random
from pathlib import Path

import pytest

from rebalancer.planner.model import Move, Station
from rebalancer.web.replay_build import build, build_graph, route, simulate

STEP = 0.0009  # about 100 m of latitude
X0, Y0 = -73.986, 40.752
N = 5  # a 5 x 5 grid of intersections


def street(a, b, trafdir="TW"):
    return {
        "properties": {"rw_type": "1", "boroughcode": "1", "bike_lane": "", "trafdir": trafdir},
        "geometry": {"type": "MultiLineString", "coordinates": [[list(a), list(b)]]},
    }


def node(i, j):
    return (round(X0 + i * STEP * 1.32, 5), round(Y0 + j * STEP, 5))


def grid(one_way_column=None):
    """Two-way streets, except column `one_way_column`, which runs north only (FT)."""
    out = []
    for i in range(N):
        for j in range(N):
            if i + 1 < N:
                out.append(street(node(i, j), node(i + 1, j)))
            if j + 1 < N:
                way = "FT" if i == one_way_column else "TW"
                out.append(street(node(i, j), node(i, j + 1), way))
    return out


def station(k, i, j, bikes, docks, out, into):
    x, y = node(i, j)
    return Station(f"s{k}", f"Station {k}", y + 1e-5, x + 1e-5, bikes, docks, out, into)


def test_van_route_never_goes_against_a_one_way_street():
    _, van = build_graph(grid(one_way_column=0), centre=node(2, 2))
    north = route(van, node(0, 0), node(0, 1))
    assert north[0] == node(0, 0) and north[-1] == node(0, 1) and len(north) == 2
    south = route(van, node(0, 1), node(0, 0))
    assert len(south) > 2  # has to go round the block


def test_bike_route_uses_two_way_streets_both_ways():
    bike, _ = build_graph(grid(), centre=node(2, 2))
    assert route(bike, node(1, 1), node(1, 3)) == [node(1, 1), node(1, 2), node(1, 3)]
    assert route(bike, node(1, 3), node(1, 1)) == [node(1, 3), node(1, 2), node(1, 1)]


def test_route_returns_none_when_unreachable():
    bike, _ = build_graph(grid(), centre=node(2, 2))
    assert route(bike, node(0, 0), (-70.0, 40.0)) is None


def run(stations, moves=(), seed=1):
    bike, van = build_graph(grid(), centre=node(2, 2))
    return simulate(stations, list(moves), node(2, 2), bike, van, random.Random(seed))


def test_station_counts_change_by_one_bike_except_for_van_jobs():
    st = [
        station(0, 1, 1, 3, 2, 12, 4),
        station(1, 3, 3, 1, 4, 3, 12),
        station(2, 2, 4, 5, 5, 6, 6),
    ]
    moves = [Move(1, 1, "s2", "s0", 3, 20, 35, 50, trip=1)]
    out = run(st, moves)
    van_at = {(t, k) for v in out["vans"] for t, k, _ in v["jobs"]}
    for k, s in enumerate(out["stations"]):
        before = s["b0"]
        for t, b in s["log"]:
            assert 0 <= b <= s["cap"]
            if (t, k) not in van_at:
                assert abs(b - before) == 1, (k, t, before, b)
            before = b


def test_no_ride_leaves_an_empty_station():
    st = [station(0, 1, 1, 0, 10, 15, 0), station(1, 3, 3, 10, 10, 0, 0)]
    out = run(st)
    assert out["stats"]["no_bike"] > 0
    assert out["stations"][0]["log"] == []  # nothing left it, nothing arrived


def test_a_rider_at_a_full_dock_rides_on_to_a_free_one():
    st = [station(0, 1, 1, 5, 0, 0, 15), station(1, 3, 3, 0, 30, 0, 0)]
    out = run(st)
    assert out["stats"]["no_dock"] > 0
    assert out["stations"][0]["log"] == []
    assert out["stations"][1]["log"][-1][1] == out["stats"]["docked"]


def test_departures_match_predicted_riders():
    st = [station(k, k % N, k // N, 50, 50, 10, 0) for k in range(20)]  # 200 expected
    left = [run(st, seed=s)["stats"].get("left", 0) for s in range(10)]
    assert abs(sum(left) / len(left) - 200) < 20


def test_rides_are_timed_in_order():
    st = [station(0, 1, 1, 10, 10, 8, 8), station(1, 3, 3, 10, 10, 8, 8)]
    for path, ts, kind in run(st)["rides"]:
        assert ts == sorted(ts) and len(path) == len(ts) >= 2
        assert kind in {"in", "out", "within"}


@pytest.mark.parametrize("morning", ["2026-11-17-0800"])
def test_build_writes_a_labelled_file(tmp_path, morning):
    src = Path(__file__).parents[1] / "app" / "recorded" / f"{morning}.json"
    streets = tmp_path / "streets.geojson"
    streets.write_text(json.dumps({"features": grid()}))
    out = build(src, streets, tmp_path / "out", vans=2)
    data = json.loads(out.read_text())
    assert out.name == f"{morning}.json"
    assert data["simulated"] is True and data["morning"] == morning
    assert data["label"].startswith("recorded at")
    assert data["plan"]["moves"] and data["plan"]["score"]
    ids = {s["id"] for s in data["stations"]}
    assert all(m["from_id"] in ids and m["to_id"] in ids for m in data["plan"]["moves"])
    assert out.stat().st_size < 2_500_000
