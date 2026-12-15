# 3D city app, step 1: server and plan API. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A FastAPI server that plans van moves on live Citi Bike counts and returns them as
JSON for the 3D page.

**Architecture:** A thin web layer over `rebalancer.app_core.live_plan`. `create_app()`
takes its data sources (live feed, station averages, clock, rates function) as arguments,
so tests run it with stubs and production passes the real ones. Plans are cached for 60 s
per settings. Live counts are cached for 60 s and averages for 6 h.

**Tech Stack:** Python 3.12, FastAPI, uvicorn, pytest with FastAPI's `TestClient` (httpx).

**Spec:** `docs/superpowers/specs/2026-12-15-city3d-design.md` (milestone 1)

## Global Constraints

- Free hosting: the server must run in one process with no database.
- `HF_TOKEN` is read from the environment, as in the existing code.
- The weather fallback must carry over: the plan says "12-month averages (…)" in
  `demand_source` when the model or weather is unavailable.
- Settings limits match today's app: zone in `ZONES`, vans 1–6, minutes in {30, 60, 90}.
- Don't touch planner logic (`rebalancer.planner.*`) or the Streamlit app.
- Run no heavy jobs on the Mac.

## Review Focus

1. **Citi Bike's feed down or timing out:** expect a 503 with a plain message, not a 500
   trace. Test: `test_plan_when_feed_is_down_says_so` (Task 2).
2. **Bad settings (vans 0 or 9, minutes 45, unknown zone):** expect a 422 naming the field,
   with no solve. Test: `test_plan_rejects_bad_settings` (Task 1).
3. **Repeated clicks with the same settings within 60 s:** expect the cached plan, with no
   re-solve and no refetch. Test: `test_same_settings_within_a_minute_reuse_the_plan`
   (Task 2).
4. **Station averages unavailable (no token, Hugging Face down):** expect a 503 that names
   the averages. Test: `test_plan_when_averages_are_unavailable_says_so` (Task 2).
5. **Feed with no `last_reported` (0) for every station:** expect `counts_at` to be null,
   with the plan still returned. Pinned in `test_plan_returns_moves_and_stations` (Task 1),
   whose fake feed has `last_reported=0`.

---

### Task 1: Plan endpoint

**Files:**
- Modify: `pyproject.toml` (new optional extra `web = ["fastapi>=0.115", "uvicorn>=0.30"]`;
  `uv lock`)
- Create: `src/rebalancer/web/__init__.py` (empty), `src/rebalancer/web/app.py`
- Test: `tests/test_web.py` (reuses `fake_live` and `PROFILE` from `tests/test_app.py`)

**Interfaces:**
- Produces: `create_app(fetch_live: Callable[[], tuple[list[StationInformation], list[StationStatus]]], load_profile: Callable[[], list[dict]], now: Callable[[], datetime], rates_fn=None, clock: Callable[[], float] = time.monotonic) -> FastAPI`
- Produces: `plan_json(result: LivePlan, zone: str) -> dict` with keys
  `zone, planned_for` (ISO, New York), `counts_at` (ISO UTC or null), `demand_source`,
  `solve_seconds`, `solver_status`, `score` (the dict from `schedule.score`), `stations`
  `[{id, name, lat, lon, bikes, docks, expected_out, expected_in, status}]`, and `moves`
  `[{van, trip, from_id, to_id, from_name, to_name, from: [lon, lat], to: [lon, lat], bikes, loaded_by: "HH:MM", delivered_by: "HH:MM"}]`
- Produces: `POST /api/plan` with body `{zone: str = "midtown", vans: int = 3, minutes: int = 60, use_model: bool = True}`

- [ ] **Step 1: Write the failing tests**

```python
def test_plan_returns_moves_and_stations(client):
    r = client.post("/api/plan", json={"zone": "midtown", "vans": 1, "minutes": 60, "use_model": False})
    assert r.status_code == 200
    body = r.json()
    assert {s["id"] for s in body["stations"]} == {"a", "b"}
    m = body["moves"][0]
    assert (m["from_id"], m["to_id"], m["van"]) == ("b", "a", 1) and m["bikes"] > 0
    assert len(m["from"]) == 2 and m["loaded_by"].count(":") == 1
    assert body["score"]["riders_affected_with_plan"] < body["score"]["riders_affected_no_moves"]
    assert "averages" in body["demand_source"] and body["counts_at"] is None

@pytest.mark.parametrize("bad", [{"vans": 0}, {"vans": 9}, {"minutes": 45}, {"zone": "mars"}])
def test_plan_rejects_bad_settings(client, calls, bad):
    r = client.post("/api/plan", json=bad)
    assert r.status_code == 422 and calls["fetch"] == 0
```

The `client` fixture builds `create_app` with `fake_live`, `PROFILE`, a fixed `now` of
2026-10-20 08:00 New York, and counts `fetch` calls in a `calls` dict.

- [ ] **Step 2: Run, and check they fail**

Run: `uv run --extra web pytest tests/test_web.py -q`. Expected: an import error for
`rebalancer.web`.

- [ ] **Step 3: Add the extra, then write `create_app` and `plan_json`**

The request model uses pydantic `Field(ge=1, le=6)` for vans and `Literal[30, 60, 90]` for
minutes. Zone is checked against `ZONES`, raising 422 by hand. The endpoint is a plain
`def`, so the solve runs in FastAPI's thread pool.

- [ ] **Step 4: Run, and check they pass.** Same command. Expected: all pass.

- [ ] **Step 5: Commit** (only with the user's go-ahead. `app_core.recorded_plan` is the
  user's uncommitted work.)

### Task 2: Caching, failures, zones, entry point

**Files:**
- Modify: `src/rebalancer/web/app.py`, `tests/test_web.py`, `pyproject.toml`
  (`[project.scripts] web-app = "rebalancer.web.app:main"`)

**Interfaces:**
- Produces: `GET /api/zones` → `[{name, lat, lon, radius_m}]` from `ZONES`, sorted by name
- Produces: `main()` runs uvicorn on `0.0.0.0:$PORT` (default 7860, the Hugging Face Space
  port), passing in the real `fetch_live`, `load_profile(hub_file("raw/profiles/station_hour.parquet"))`
  and `datetime.now(NY)`
- Failures: an error from `fetch_live` → 503 `{"detail": "Citi Bike's live feed isn't
  responding right now. Try again in a minute."}`. An error from `load_profile` → 503
  `{"detail": "The station averages couldn't be loaded right now."}`.

- [ ] **Step 1: Write the failing tests**

```python
def test_same_settings_within_a_minute_reuse_the_plan(client, calls, tick):
    body = {"vans": 1, "use_model": False}
    a = client.post("/api/plan", json=body).json()
    b = client.post("/api/plan", json=body).json()
    assert a == b and calls["fetch"] == 1
    tick(61)
    client.post("/api/plan", json=body)
    assert calls["fetch"] == 2

def test_different_settings_are_planned_separately(client, calls):
    client.post("/api/plan", json={"vans": 1, "use_model": False})
    client.post("/api/plan", json={"vans": 2, "use_model": False})
    assert calls["plans"] == 2  # counted via a wrapped live_plan

def test_plan_when_feed_is_down_says_so(make_client):
    r = make_client(fetch=boom).post("/api/plan", json={})
    assert r.status_code == 503 and "live feed" in r.json()["detail"]

def test_plan_when_averages_are_unavailable_says_so(make_client):
    r = make_client(profile=boom).post("/api/plan", json={})
    assert r.status_code == 503 and "averages" in r.json()["detail"]

def test_zones_lists_every_planning_area(client):
    z = client.get("/api/zones").json()
    assert [x["name"] for x in z] == sorted(ZONES) and z[0]["radius_m"] > 0
```

`tick` advances the injected `clock`. The live feed's own cache is keyed on the same clock,
and so is the profile cache (6 h).

- [ ] **Step 2: Run, and check they fail.** Expected: failures on caching, 503s and zones.
- [ ] **Step 3: Write the caches, error handling, zones and `main`.**
- [ ] **Step 4: Run, and check they pass.** Then run the full suite
  (`uv run --all-extras pytest -q`) and `uv run ruff check . && uv run ruff format --check .`.
- [ ] **Step 5: Run it locally.** `HF_TOKEN=… uv run --extra web web-app`, then
  `curl -s -XPOST localhost:7860/api/plan -H 'content-type: application/json' -d '{"vans":3}'`.
  Expected: JSON with Midtown stations and moves within about 10 s. Without a token,
  expect the 503 averages message.
- [ ] **Step 6: Commit** (with the user's go-ahead).
