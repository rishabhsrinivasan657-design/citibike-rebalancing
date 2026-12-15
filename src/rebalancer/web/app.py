"""Server for the 3D city app: plans van moves on live counts and returns them as JSON.

The page reads Citi Bike's live counts straight from the feed; it only asks this server
for plans, since the planner (Python and a solver) can't run in a browser.

Run locally:  uv run --extra web web-app   (needs HF_TOKEN for the station averages)
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from rebalancer.app_core import LivePlan, live_plan
from rebalancer.ingest.gbfs import StationInformation, StationStatus
from rebalancer.planner.run import ZONES

Live = tuple[list[StationInformation], list[StationStatus]]
STATIC = Path(__file__).parent / "static"  # the 3D page
REPLAY = Path(__file__).parent / "replay"  # recorded mornings, built in CI (replay_build.py)
MORNING = re.compile(r"\d{4}-\d{2}-\d{2}-\d{4}")

PLAN_REUSE_S = 60  # same settings within a minute: same plan (counts update once a minute)
LIVE_REUSE_S = 60
PROFILE_REUSE_S = 6 * 3600
FEED_DOWN = "Citi Bike's live feed isn't responding right now. Try again in a minute."
AVERAGES_DOWN = "The station averages couldn't be loaded right now."
PLAN_FAILED = "Couldn't build a plan right now. Try again in a minute."
NO_REPLAY = "No replay for that morning."
log = logging.getLogger(__name__)


class Reuse:
    """Keep each answer for a while, so repeated requests don't refetch or re-solve."""

    def __init__(self, seconds: float, clock: Callable[[], float]):
        self.seconds, self.clock, self.kept, self.lock = seconds, clock, {}, threading.Lock()

    def get(self, key, make):
        with self.lock:  # one solve at a time per server; a second click waits and reuses it
            hit = self.kept.get(key)
            if hit and self.clock() - hit[0] < self.seconds:
                return hit[1]
            value = make()
            self.kept[key] = (self.clock(), value)
            return value


class Page(StaticFiles):
    """The page's files, re-checked on every visit (cheap: unchanged files answer 304), so
    after a deploy no browser mixes a cached old page with new scripts."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


class PlanRequest(BaseModel):
    zone: str = "midtown"
    vans: int = Field(3, ge=1, le=6)
    minutes: Literal[30, 60, 90] = 60
    use_model: bool = True


def plan_json(result: LivePlan, zone: str, counts_at: datetime | None) -> dict:
    """The plan as the page draws it: stations, numbered van moves and the score."""
    inst, start = result.inst, result.now_local.replace(second=0, microsecond=0)
    by_id = inst.by_id()
    stations = [
        {
            "id": s.id,
            "name": s.name,
            "lat": s.lat,
            "lon": s.lon,
            "bikes": s.bikes,
            "docks": s.docks,
            "expected_out": round(s.departures, 1),
            "expected_in": round(s.arrivals, 1),
            "status": row["status"],
        }
        for s, row in zip(inst.stations, result.stations, strict=True)
    ]
    moves = []
    for m in result.plan.moves:
        a, b = by_id[m.from_id], by_id[m.to_id]
        moves.append(
            {
                "van": m.van,
                "trip": m.trip or m.order,
                "from_id": a.id,
                "to_id": b.id,
                "from_name": a.name,
                "to_name": b.name,
                "from": [a.lon, a.lat],
                "to": [b.lon, b.lat],
                "bikes": m.bikes,
                "loaded_by": f"{start + timedelta(minutes=m.pickup_at_min):%H:%M}",
                "delivered_by": f"{start + timedelta(minutes=m.arrive_at_min):%H:%M}",
            }
        )
    return {
        "zone": zone,
        "planned_for": start.isoformat(),
        "counts_at": counts_at.isoformat() if counts_at else None,
        "demand_source": result.demand_source,
        "solve_seconds": round(result.plan.solve_seconds, 2),
        "solver_status": result.plan.status,
        "score": result.score,
        "stations": stations,
        "moves": moves,
    }


def counts_time(live: Live) -> datetime | None:
    """When the newest station in the feed reported; None if the feed doesn't say."""
    latest = max((s.last_reported or 0 for s in live[1]), default=0)
    return datetime.fromtimestamp(latest, UTC) if latest > 0 else None


def create_app(
    fetch_live: Callable[[], Live],
    load_profile: Callable[[], list[dict]],
    now: Callable[[], datetime],
    rates_fn=None,
    clock: Callable[[], float] = time.monotonic,
    static_dir: Path | None = STATIC,
    replay_dir: Path | None = REPLAY,
) -> FastAPI:
    app = FastAPI(title="Citi Bike van planner")
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    plans, feed, averages = (Reuse(s, clock) for s in (PLAN_REUSE_S, LIVE_REUSE_S, PROFILE_REUSE_S))

    def fetched(source, reuse, message):
        try:
            return reuse.get(None, source)
        except (Exception, SystemExit) as exc:  # hub_file exits when HF_TOKEN is missing
            raise HTTPException(503, message) from exc

    @app.get("/api/zones")
    def zones() -> list[dict]:
        return [
            {"name": name, "lat": centre[0], "lon": centre[1], "radius_m": radius}
            for name, (centre, radius) in sorted(ZONES.items())
        ]

    @app.post("/api/plan")
    def plan(req: PlanRequest) -> dict:
        if req.zone not in ZONES:
            raise HTTPException(
                422, f"Unknown zone {req.zone!r}. Zones: {', '.join(sorted(ZONES))}"
            )

        def solve() -> dict:
            live = fetched(fetch_live, feed, FEED_DOWN)
            profile = fetched(load_profile, averages, AVERAGES_DOWN)
            try:
                result = live_plan(
                    req.zone, req.vans, req.minutes, req.use_model, profile, live, now(), rates_fn
                )
            except (Exception, SystemExit) as exc:  # e.g. the model files can't be downloaded
                log.exception("plan failed")
                raise HTTPException(503, PLAN_FAILED) from exc
            return plan_json(result, req.zone, counts_time(live))

        return plans.get(tuple(req.model_dump().values()), solve)

    def mornings() -> dict[str, Path]:
        if not replay_dir or not replay_dir.is_dir():
            return {}
        return {p.stem: p for p in replay_dir.glob("*.json") if MORNING.fullmatch(p.stem)}

    @app.get("/api/replay")
    def replay_list() -> list[dict]:
        out = []
        for name, path in sorted(mornings().items()):
            try:
                label = json.loads(path.read_text()).get("label", name)
            except (OSError, ValueError):
                continue
            out.append({"morning": name, "label": label})
        return out

    @app.get("/api/replay/{morning}")
    def replay(morning: str) -> FileResponse:
        path = mornings().get(morning)  # only names found in the folder: no path tricks
        if path is None:
            raise HTTPException(404, NO_REPLAY)
        return FileResponse(path, media_type="application/json")

    if static_dir:  # after the API routes, so /api/... never falls through to a file
        app.mount("/", Page(directory=static_dir, html=True), name="page")

    return app


def main() -> None:
    import uvicorn

    from rebalancer.app_core import NY, fetch_live
    from rebalancer.planner.run import hub_file, load_profile

    app = create_app(
        fetch_live=fetch_live,
        load_profile=lambda: load_profile(hub_file("raw/profiles/station_hour.parquet")),
        now=lambda: datetime.now(NY),
    )
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "7860")))
