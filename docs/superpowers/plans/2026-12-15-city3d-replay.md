# 3D city app, step 3: replay the recorded mornings

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The live page gets a Replay mode for the recorded Midtown mornings (Nov 16 and 17, 8–9am).
It shows recorded counts, the planner's van moves driven along real streets, and simulated riders
drawn as strands, all clearly labelled as simulated.

**Architecture:** The sample's `build_data.py` becomes a module, `rebalancer.web.replay_build`. A
GitHub Actions workflow runs it: it fetches NYC Open Data street centrelines, builds one JSON per
recorded morning, and commits them to `src/rebalancer/web/replay/`. The server serves them at
`GET /api/replay` (list) and `GET /api/replay/{morning}`, gzipped. On the page, `replay.js` holds
the pure timing logic, tested with `node --test`, and `app.js` draws it with deck.gl
(TripsLayer, SimpleMeshLayer).

**Tech Stack:** Python 3.12, FastAPI, deck.gl 9.1.14 `TripsLayer`/`SimpleMeshLayer`, node:test,
GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-15-city3d-design.md` (Goals: replay; Replay data; Tests).

## Global Constraints

- Nothing heavy on the Mac. The streets file is fetched and the replay JSON is built only in CI.
- Overpass is banned for this IP. Streets come only from
  `https://data.cityofnewyork.us/resource/inkn-q76z.geojson` with
  `$where=within_box(the_geom,40.776,-74.010,40.732,-73.955)` and `$limit=20000`.
- Live now mode never shows simulated riders or vans.
- In Replay, the screen says **"Simulated riders"** wherever strands show. Counts are labelled
  "recorded at 8:00am", and the moves "the planner's moves (not real van tracking)".
- No change to the planner, model or scoring.
- Page: no build step; ES modules; MapLibre 4.7.1 and deck.gl 9.1.14 pinned, as in step 2.
- Each built morning file must be at most 2.5 MB before gzip.

## Prerequisite (needs your OK)

Replay reads `app/recorded/2026-11-16-0800.json` and `2026-11-17-0800.json` through
`recorded_plan()` in `src/rebalancer/app_core.py`. Both are **uncommitted work in your checkout**,
together with their test in `tests/test_app.py` and the Streamlit changes that use them. Task 1
commits only the data files, `recorded_plan`/`plan_view` and that one test. The Streamlit changes,
Makefile and `demo-video/` stay uncommitted unless you say otherwise.

## Review Focus

- A ride never leaves an empty station and never docks at a full one. The builder's own
  simulation is replayed against the station logs in a test.
- A morning name that isn't in the list (`../etc`, `2026-11-18-0800`) returns 404 and reads no
  file. Tested in Task 3.
- Switching Replay → Live now clears every simulated layer and restarts the 30 s feed. Tested in
  Task 4 (logic) and Task 5 (browser).
- If the replay file fails to load (offline, 404), the page stays in Live now and says
  "The replay couldn't be loaded." Tested in Task 5.
- Scrubbing the timeline backwards gives the same station counts as playing forward to that
  second. Tested in Task 4.

---

### Task 1: Commit the recorded mornings and `recorded_plan`

**Files:**
- Commit as is: `app/recorded/2026-11-16-0800.json`, `app/recorded/2026-11-17-0800.json`
- Commit the hunk only: `src/rebalancer/app_core.py` (`recorded_plan`, `plan_view`)
- Commit the hunk only: `tests/test_app.py` (`test_recorded_plan_replans_a_saved_morning_with_any_number_of_vans`)

**Interfaces:**
- Produces: `recorded_plan(path: Path, vans: int) -> LivePlan` (`.inst`, `.result`, `.score`, `.demand_source`).

- [ ] **Step 1:** In a clean worktree from `origin/main`, apply only those hunks
  (`git diff -- <file>`, then trim). Run `uv run --all-extras pytest -q tests/test_app.py`. Expected: all pass.
- [ ] **Step 2:** Run the whole suite and lint. Expected: green.
- [ ] **Step 3:** Commit: "Save the two recorded mornings and plan them on demand".

### Task 2: Replay builder module

**Files:**
- Create: `src/rebalancer/web/replay_build.py` (from `prototypes/city3d/build_data.py`)
- Test: `tests/test_replay_build.py`

**Interfaces:**
- Consumes: `recorded_plan`, and `plan_json(result, zone, counts_at)` from `rebalancer.web.app`.
- Produces:
  - `build_graph(features: list[dict]) -> tuple[Graph, Graph]` (bike graph, van graph).
  - `route(g: Graph, s: Node, t: Node) -> list[Node] | None`.
  - `simulate(stations, plan, bike_g, van_g, rng: random.Random) -> Replay`.
  - `build(morning: Path, streets: Path, out_dir: Path, vans: int = 3) -> Path`.
  - CLI: `python -m rebalancer.web.replay_build STREETS OUT_DIR MORNING...`.
- Output JSON (one per morning, `<stem>.json`):
  `{morning, label, counts_at, simulated: true, assumptions: {within_share: 0.5, bike_speed_ms: 4.2, seed},
  plan: <plan_json output>, stations: [{id, n, p, cap, b0, log}], rides: [[path, ts, kind]],
  vans: [{van, path, ts, jobs}], stats: {rides, no_bike, no_dock}}`.
  `kind` is `"in"`, `"out"` or `"within"`.

Port the sample's logic unchanged except for these four changes. Global `random` becomes an injected
`random.Random(seed)`, with the seed taken from the morning's date (`20261117`). Module-level state
becomes function arguments. Street features are passed in, so tests use a tiny hand-made grid. Each
station row gets its GBFS `id`, so the page can join it to the plan's `from_id`/`to_id`.

- [ ] **Step 1: Write the failing tests.** Use a 4×4 two-way street grid (100 m blocks) with one
  one-way avenue, and three stations on it.
  - `test_route_follows_one_way_streets`: the van route from A to B never goes against `trafdir`. The bike route on a `TW` street exists both ways.
  - `test_route_returns_none_when_unreachable`.
  - `test_station_logs_never_go_below_zero_or_above_capacity`: run `simulate` with seed 1, then assert `0 <= bikes <= cap` for every log entry.
  - `test_replaying_rides_reproduces_the_station_logs`: rebuild each station's count from `b0` plus ride starts and ends plus van jobs. It must equal the last log value.
  - `test_departures_match_predicted_riders`: give 200 departures across stations and run 20 seeds. The mean total departures is within 10% of 200, minus `no_bike`.
  - `test_build_writes_labelled_file`: run `build()` on a saved tiny morning. Assert `simulated is True`, `plan["moves"]` is non-empty, size ≤ 2.5 MB, and every ride's `ts` is sorted.
- [ ] **Step 2:** Run `uv run --all-extras pytest tests/test_replay_build.py -q`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement the module as described.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run the full suite and ruff.
- [ ] **Step 5:** Commit: "Build replay data for the recorded mornings".

### Task 3: Build in CI, serve from the API

**Files:**
- Create: `.github/workflows/replay.yml`
- Create: `src/rebalancer/web/replay/` (filled by the workflow)
- Modify: `src/rebalancer/web/app.py`, `tests/test_web.py`

**Interfaces:**
- Produces:
  - `GET /api/replay` returns `[{morning, label}]`, sorted.
  - `GET /api/replay/{morning}` returns the file, or a 404 with "No replay for that morning.".
  - `create_app(..., replay_dir: Path | None = REPLAY)`.
  - `GZipMiddleware(minimum_size=1000)` on the app.

- [ ] **Step 1: Write the failing tests:** `test_replay_list`, `test_replay_file_is_served_gzipped`
  (`Accept-Encoding: gzip`, so `content-encoding == "gzip"`), and `test_unknown_or_unsafe_morning_is_404`
  (parametrised: `2026-11-18-0800`, `..%2Fapp`, `x.json`). Use a `tmp_path` replay dir with
  one tiny file.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. A morning is served only if its name matches `^\d{4}-\d{2}-\d{2}-\d{4}$` and
  `<name>.json` exists in the directory listing.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Write `replay.yml`. It runs on `workflow_dispatch` and on a push to `main` that
  touches `app/recorded/**` or `src/rebalancer/web/replay_build.py`, with `permissions:
  contents: write`. The steps:
  1. Checkout and `uv sync --extra app --extra web`.
  2. Fetch the streets with the curl query above, with `--fail --retry 3`.
  3. Run `python -m rebalancer.web.replay_build streets.geojson src/rebalancer/web/replay app/recorded/*.json`.
  4. If the files changed, commit them as `github-actions[bot]` ("Rebuild replay data") and push.

  A push made with the default token doesn't start another workflow run, so there's no loop.
- [ ] **Step 6:** Commit and push (with your go-ahead), then run the workflow with `gh workflow run replay.yml`.
  Expected: a bot commit adding two files of ≤ 2.5 MB each, and the logs print each morning's ride counts.

### Task 4: Replay timing logic

**Files:**
- Create: `src/rebalancer/web/static/replay.js`
- Test: `tests/web/replay.test.mjs`

**Interfaces:**
- Produces (all pure):
  - `at(path, ts, t) -> {p:[lon,lat], heading, i}`. Clamps before the start and after the end; binary search.
  - `bikesAt(station, t) -> number`: `b0` before the first log entry.
  - `activeRides(rides, t) -> ride[]`: rides with `t0 <= t <= t1`.
  - `prepare(replayJson) -> {stations, rides, vans, plan, end: 3600}`: adds `t0`, `t1`, a small per-ride offset (seeded, so it's the same on every load) and `path3`.
  - `formatClock(counts_at, t) -> "8:14 AM"`.

- [ ] **Step 1:** Write the tests. These four fail until `replay.js` exists:
  - `at` at the start, the middle and the end, and the heading of an eastward segment is 90°.
  - `bikesAt` gives the same values in forward order and in shuffled order (scrubbing).
  - `activeRides` boundaries.
  - `prepare` is deterministic across two calls.
- [ ] **Step 2:** Run `node --test tests/web/*.test.mjs`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS. **Step 5:** Commit.

### Task 5: Replay mode on the page

**Files:**
- Modify: `src/rebalancer/web/static/index.html`, `app.js`, `map.js`, `style.css`
- Create: `src/rebalancer/web/static/models.js` (the sample's `model()`, `BIKE`, `VAN` meshes)

What it does:
- A mode switch in the about panel: **Live now** | **Replay**. Replay offers a morning picker,
  filled from `/api/replay`. The switch is hidden if that list is empty or fails.
- Entering Replay:
  - Stop the 30 s feed and hide the live towers.
  - Draw recorded towers from `bikesAt`, rider strands (`TripsLayer`, coloured in/out/within with the step 2 palette), bike meshes, van trails and van meshes.
  - Show a timeline bar: Play/Pause, a 1× / 20× / 60× speed control, and a range input over 0–3600 s that works from the keyboard. Space toggles play.
  - The planner panel is replaced by the morning's recorded plan, using `showPlan` with `json.plan`.
- Views: New York, Midtown, Street, and in Replay only, **Ride along** and **Follow van**. These are the sample's `chase` behaviour.
- Labels: a fixed badge "Simulated riders: the who-goes-where is invented; counts and van moves
  are from the recording" is shown while in Replay. The legend switches to show "in / out / within / van".
- Leaving Replay clears every replay layer, shows the live towers and restarts the feed at once.
- If the replay file fails to load, the page stays in Live now and `#msg` says
  "The replay couldn't be loaded."
- With reduced motion, Replay starts paused.

- [ ] **Step 1:** Implement. Run `node --check` on each module.
- [ ] **Step 2: Browser check** against the local server, with the replay files from Task 3's
  workflow pulled down. Check each of these:
  1. Live → Replay → Live: no rider layer is left behind, and the feed note updates within 30 s.
  2. Scrub to 8:30 and play: the counts move and rides appear.
  3. Follow van tracks van 1.
  4. Phone width (375 px): the timeline fits.
  5. Block `/api/replay/*`: the error shows and Live stays.
  6. The console has no errors.
- [ ] **Step 3:** Run the full checks (`pytest`, `ruff`, `node --test`). Commit: "Add replay mode to the 3D city page".

### Task 6: Tidy

- [ ] Delete `prototypes/city3d/` from your checkout. It's untracked, so I'll ask before deleting.
- [ ] Mark milestone 3 done in the spec, with what was checked and what wasn't (the frame rate, if the pane is hidden again).
