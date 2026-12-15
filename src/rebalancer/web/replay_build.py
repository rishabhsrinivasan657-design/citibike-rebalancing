"""Build the replay data for a recorded morning (one JSON file per morning).

Real: station locations, bike counts recorded at the start, predicted riders per station
for the hour, the planner's van moves, and NYC Open Data street centrelines.
Simulated: every individual ride (who goes where, when, and by which streets).

Runs in CI (.github/workflows/replay.yml), never on a laptop:

    python -m rebalancer.web.replay_build STREETS.geojson OUT_DIR app/recorded/*.json
"""

from __future__ import annotations

import heapq
import json
import math
import random
import sys
from collections import Counter, defaultdict
from pathlib import Path

Node = tuple[float, float]  # (lon, lat), rounded
Graph = dict[Node, list[tuple[Node, float, list]]]

BIKE_MS = 4.2  # riding speed, metres per second
WITHIN = 0.5  # assumed share of pickups that end at another station in the area
SECONDS = 3600
MIDTOWN = (-73.984, 40.754)
STREET_TYPES = {"1", "3", "6", "10", "13"}  # streets and bridges/tunnels a bike can use
BIKE_LANES = {"1", "2", "3"}
KX, KY = 111320 * math.cos(math.radians(40.754)), 110950


def dist(a, b) -> float:
    """Metres between two (lon, lat) points; flat-earth is fine at city scale."""
    return math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY)


# --- streets -> graph ----------------------------------------------------------------
def build_graph(features: list[dict], centre: Node = MIDTOWN, borough: str = "1"):
    """Bike and van street graphs from NYC centreline features. Bikes may use either
    direction of a two-way street and favour bike lanes; vans follow traffic direction."""
    edges = []
    for f in features:
        p = f["properties"]
        if p.get("rw_type") not in STREET_TYPES or p.get("boroughcode") != borough:
            continue
        for line in f["geometry"]["coordinates"]:
            pts = [(round(x, 6), round(y, 6)) for x, y in line]
            length = sum(dist(a, b) for a, b in zip(pts, pts[1:], strict=False))
            cost = length * (0.75 if p.get("bike_lane") in BIKE_LANES else 1.0)
            edges.append((pts, length, cost, p.get("trafdir")))
    bike: Graph = defaultdict(list)
    van: Graph = defaultdict(list)
    for pts, length, cost, way in edges:
        a, b = (tuple(round(c, 5) for c in pts[i]) for i in (0, -1))
        if way in {"FT", "TW", "NV"}:
            bike[a].append((b, cost, pts))
        if way in {"TF", "TW", "NV"}:
            bike[b].append((a, cost, pts[::-1]))
        if way in {"FT", "TW"}:
            van[a].append((b, length, pts))
        if way in {"TF", "TW"}:
            van[b].append((a, length, pts[::-1]))
    return largest_component(bike, centre), largest_component(van, centre)


def largest_component(g: Graph, centre: Node) -> Graph:
    """Nodes that can reach, and be reached from, the node nearest the centre."""
    rev: Graph = defaultdict(list)
    for a, outs in list(g.items()):
        for b, c, p in outs:
            rev[b].append((a, c, p))

    def reach(graph, s):
        seen, todo = {s}, [s]
        while todo:
            for b, *_ in graph.get(todo.pop(), []):
                if b not in seen:
                    seen.add(b)
                    todo.append(b)
        return seen

    start = min(list(g), key=lambda n: dist(n, centre))
    ok = reach(g, start) & reach(rev, start)
    return {a: [e for e in g.get(a, []) if e[0] in ok] for a in ok}


def varied(g: Graph, rng: random.Random, n: int = 16) -> list[Graph]:
    """Copies of the graph with slightly different street costs: riders don't all
    pick the same avenue."""
    return [
        {a: [(b, c * rng.uniform(1, 1.6), p) for b, c, p in outs] for a, outs in g.items()}
        for _ in range(n)
    ]


def route(g: Graph, s: Node, t: Node) -> list | None:
    """Cheapest path from s to t as a list of points (A*); None if t can't be reached."""
    best, prev, heap = {s: 0.0}, {}, [(dist(s, t) * 0.75, s)]
    while heap:
        _, n = heapq.heappop(heap)
        if n == t:
            break
        for b, c, pts in g.get(n, []):
            d = best[n] + c
            if d < best.get(b, 1e18):
                best[b], prev[b] = d, (n, pts)
                heapq.heappush(heap, (d + dist(b, t) * 0.75, b))
    if t not in best:
        return None
    legs = []
    while t != s:
        t, pts = prev[t]
        legs.append(pts)
    out: list = []
    for pts in reversed(legs):
        out += pts if not out else pts[1:]
    return out or [s]


def timed(path, t0: float, t1: float | None = None, speed: float = BIKE_MS):
    """Path -> points and the second (after the start) each is passed."""
    cum = [0.0]
    for a, b in zip(path, path[1:], strict=False):
        cum.append(cum[-1] + dist(a, b))
    total = cum[-1] or 1
    dur = (t1 - t0) if t1 is not None else total / speed
    return (
        [[round(x, 5), round(y, 5)] for x, y in path],
        [round(t0 + dur * c / total, 1) for c in cum],
    )


def thin(path, ts, tolerance: float = 1.5):
    """Drop points that sit on a straight line, so the file stays small."""
    keep = [0]
    for i in range(1, len(path) - 1):
        a, b, p = path[keep[-1]], path[i + 1], path[i]
        ax, ay = (b[0] - a[0]) * KX, (b[1] - a[1]) * KY
        px, py = (p[0] - a[0]) * KX, (p[1] - a[1]) * KY
        if abs(ax * py - ay * px) / (math.hypot(ax, ay) or 1) > tolerance:
            keep.append(i)
    keep.append(len(path) - 1)
    return [path[i] for i in keep], [ts[i] for i in keep]


# --- simulate ------------------------------------------------------------------------
def poisson(mean: float, rng: random.Random) -> int:
    n, t = 0, rng.expovariate(1)
    while t < mean:
        n, t = n + 1, t + rng.expovariate(1)
    return n


def simulate(stations, moves, depot_lonlat, bike_g, van_g, rng, within: float = WITHIN):
    """One simulated hour: rides drawn from each station's predicted riders, the planner's
    van moves driven along real streets, and each station's bike count as it changes.

    A ride never starts at an empty station; a rider who finds a full dock rides on to the
    nearest station with a free one."""
    tastes = varied(bike_g, rng)
    pos = [(s.lon, s.lat) for s in stations]
    bike_nodes, van_nodes = list(bike_g), list(van_g)
    near = [min(bike_nodes, key=lambda n: dist(n, p)) for p in pos]
    near_van = [min(van_nodes, key=lambda n: dist(n, p)) for p in pos]
    lats = [n[1] for n in bike_nodes]
    # where rides from or to outside the area cross its edge
    gates = [n for n in bike_nodes if n[1] > max(lats) - 0.0012 or n[1] < min(lats) + 0.0012]
    stats: Counter = Counter()

    need = [poisson(s.arrivals, rng) for s in stations]  # arrivals still to come, per station
    trips = []
    for i, _ in enumerate(stations):
        for _ in range(poisson(stations[i].departures, rng)):
            t, j = rng.uniform(0, SECONDS), None
            if rng.random() < within:
                w = [
                    need[k] * math.exp(-abs(dist(pos[i], pos[k]) - 1300) / 500) if k != i else 0
                    for k in range(len(stations))
                ]
                if sum(w) > 0:
                    j = rng.choices(range(len(stations)), w)[0]
                    need[j] -= 1
            trips.append((t, i, j))
    inbound = [(rng.uniform(0, SECONDS), j) for j, n in enumerate(need) for _ in range(n)]

    def gate_for(p):
        return rng.choices(gates, [math.exp(-abs(n[0] - p[0]) * KX / 700) for n in gates])[0]

    def ride_path(g, a, b):
        return route(g, a, b) or [a, b]

    events: list = []  # heap: (second, tiebreak, kind, payload)
    tick = iter(range(10**9))
    for t, i, j in trips:
        heapq.heappush(events, (t, next(tick), "leave", (i, j)))
    for t, j in inbound:
        p = ride_path(rng.choice(tastes), gate_for(pos[j]), near[j])
        _, ts = timed([*p, pos[j]], 0)
        path, ts = timed([*p, pos[j]], t - ts[-1])  # arrives at t
        heapq.heappush(events, (t, next(tick), "dock", (j, path, ts, "in")))

    # the planner's van moves, driven along real streets
    by_id = {s.id: k for k, s in enumerate(stations)}
    vans = []
    depot = min(van_nodes, key=lambda n: dist(n, depot_lonlat))
    for v in sorted({m.van for m in moves}):
        stops, seen = [], set()
        mine = sorted((m for m in moves if m.van == v), key=lambda m: m.arrive_at_min)
        for m in mine:
            key = (m.trip or m.order, m.from_id)
            if key not in seen:
                seen.add(key)
                load = sum(x.bikes for x in mine if (x.trip or x.order, x.from_id) == key)
                stops.append((m.pickup_at_min * 60, by_id[m.from_id], -load))
            stops.append((m.arrive_at_min * 60, by_id[m.to_id], m.bikes))
        at, t, path, ts, jobs = depot, 0.0, [], [], []
        for done, k, delta in sorted(stops, key=lambda s: s[0]):
            p = route(van_g, at, near_van[k]) or [at, near_van[k]]
            if len(p) < 2:
                p = [at, near_van[k]]
            drive_end = max(t + 1, done - 120)  # the last two minutes: loading
            a, b = timed(p, t, drive_end)
            path += a
            ts += b
            at, t = near_van[k], done
            path.append(a[-1])
            ts.append(round(done, 1))
            jobs.append([round(done), k, delta])
            heapq.heappush(events, (done, next(tick), "van", (k, delta)))
        vans.append({"van": v, "path": path, "ts": ts, "jobs": jobs})

    bikes = [s.bikes for s in stations]
    cap = [s.bikes + s.docks for s in stations]
    log: list[list] = [[] for _ in stations]  # per station: [second, bikes after]
    rides = []

    def change(k, t, d):
        bikes[k] = min(cap[k], max(0, bikes[k] + d))  # a van can't load more than is there
        log[k].append([round(t), bikes[k]])

    while events:
        t, _, kind, data = heapq.heappop(events)
        if kind == "leave":
            i, j = data
            if bikes[i] == 0:
                stats["no_bike"] += 1
                continue
            goal = near[j] if j is not None else gate_for(pos[i])
            p = ride_path(rng.choice(tastes), near[i], goal)
            change(i, t, -1)
            stats["left"] += 1
            tail = [pos[j]] if j is not None else []
            path, ts = timed([pos[i], *p, *tail], t)
            if j is None:
                rides.append([path, ts, "out"])
            else:
                heapq.heappush(events, (ts[-1], next(tick), "dock", (j, path, ts, "within")))
        elif kind == "dock":
            j, path, ts, how = data
            if bikes[j] >= cap[j]:  # full: ride on to the nearest station with a free dock
                stats["no_dock"] += 1
                free = [k for k in range(len(stations)) if bikes[k] < cap[k] and near[k] != near[j]]
                if not free:
                    stats["no_dock_anywhere"] += 1
                    continue
                k = min(free, key=lambda k: dist(pos[k], pos[j]))
                a, b = timed([*ride_path(bike_g, near[j], near[k]), pos[k]], t)
                heapq.heappush(
                    events, (b[-1], next(tick), "dock", (k, path + a[1:], ts + b[1:], how))
                )
                continue
            change(j, t, 1)
            stats["docked"] += 1
            rides.append([path, ts, how])
        else:
            change(data[0], t, data[1])

    rides = [[*thin(r[0], r[1]), r[2]] for r in rides if r[1][-1] > 0 and r[1][0] < SECONDS]
    rows = [
        {
            "id": s.id,
            "n": s.name,
            "p": [round(s.lon, 5), round(s.lat, 5)],
            "cap": c,
            "b0": s.bikes,
            "log": g,
        }
        for s, c, g in zip(stations, cap, log, strict=True)
    ]
    return {"stations": rows, "rides": rides, "vans": vans, "stats": dict(stats)}


# --- one file per morning --------------------------------------------------------------
def build(morning: Path, streets: Path, out_dir: Path, vans: int = 3, graphs=None) -> Path:
    """Plan the recorded morning, simulate its hour and write OUT_DIR/<morning>.json."""
    from rebalancer.app_core import recorded_plan
    from rebalancer.web.app import plan_json

    bike_g, van_g = graphs or build_graph(json.loads(streets.read_text())["features"])
    seed = int(morning.stem.replace("-", "")[:8])
    result = recorded_plan(morning, vans)
    inst = result.inst
    sim = simulate(
        inst.stations, result.plan.moves, inst.depot[::-1], bike_g, van_g, random.Random(seed)
    )
    out = {
        "morning": morning.stem,
        "label": result.demand_source,
        "counts_at": result.now_local.isoformat(),
        "simulated": True,
        "assumptions": {"within_share": WITHIN, "bike_speed_ms": BIKE_MS, "seed": seed},
        "plan": plan_json(result, "midtown", result.now_local),
        **sim,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"{morning.stem}.json"
    path.write_text(json.dumps(out, separators=(",", ":")))
    return path


def main(argv: list[str] | None = None) -> None:
    args = argv if argv is not None else sys.argv[1:]
    if len(args) < 3:
        sys.exit("usage: python -m rebalancer.web.replay_build STREETS OUT_DIR MORNING...")
    streets, out_dir, mornings = Path(args[0]), Path(args[1]), [Path(a) for a in args[2:]]
    graphs = build_graph(json.loads(streets.read_text())["features"])
    for m in mornings:
        path = build(m, streets, out_dir, graphs=graphs)
        data = json.loads(path.read_text())
        kinds = Counter(r[2] for r in data["rides"])
        size = path.stat().st_size
        print(f"{path.name}: {dict(kinds)} {data['stats']} {size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
