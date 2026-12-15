# 3D city app: design

Date: 2026-12-15. Status: approved; milestones 1–3 built (replay data waits on its first CI run).

## Why

The Streamlit app works, but it's a flat map in a sidebar layout. Its servers are also slow
(25 s for a plan GitHub does in 0.3–3 s) and cold-start often. We want a 3D New York that
feels alive, and still tells the truth. It's a portfolio piece for data-engineering and quant
roles, so every number on screen has to be one we can defend in an interview.

The throwaway sample in `prototypes/city3d/` was reviewed and approved for direction:
dark look, 3D buildings, station towers, Live now mode.

## Goals

- **Live now is the default view.** Every Citi Bike station in the city is drawn as a
  tower with its real bike and dock counts. They refresh every 30 seconds from Citi Bike's
  public feed, which the browser can read directly. Rings pulse where counts changed.
- **Plan van moves on demand.** You pick the area, the number of vans (1–6), how far ahead
  to plan (30/60/90 min) and whether to use the prediction model, then press Plan. The
  server runs the existing planner on live counts. The moves are drawn as green arcs from
  pickup to drop-off station, numbered in order, alongside the move list and the score
  (riders affected with no vans, and with the plan).
- **Replay the recorded mornings** (Nov 16 and 17, 8–9am, Midtown). This is the sample's
  replay mode: recorded counts, the planner's van moves, and simulated riders drawn as
  strands. It's labelled as simulated on screen.
- Station towers can be clicked for a card with the name, bikes, free docks and recent
  history.
- Views: City, Street, and in replay only, Ride along and Follow van.
- It runs smoothly on a laptop and is usable on a phone.

## Non-goals

- Live rider positions: they aren't public. Live mode shows no rider strands (decided
  2026-12-15: "Real data only").
- Real van positions: Lyft doesn't publish them. Our arcs are a plan, not tracking.
- New planning logic. The planner, model and scoring stay as they are.
- A light look. Dark only.

## Anti-goals (failure even if it works)

- Anything on screen that looks real but is invented, in Live now mode.
- A page that hangs on a blank screen. If the planner or a feed is down, the map still
  shows what it can and says what's missing.
- A plan that's silently stale. The screen shows when the plan was made and on which counts.

## Constraints

- Free hosting.
- Data and model live on Hugging Face and need the existing read-only `HF_TOKEN`.
- The Open-Meteo weather service rate-limits. The existing fallback to 12-month averages
  (commit f9cc0bf) must carry over.
- No heavy jobs on the user's Mac. Builds and checks run in CI.
- Overpass is banned for this IP. Street data for the replay comes from NYC Open Data
  centerlines, built ahead of time.

## Approaches considered

1. **Our own small server (picked).** One Hugging Face Space (Docker) serves the page and a
   planning API. You keep on-demand plans with your own settings. Cost: the Space sleeps
   after 48 h idle (the first visit after that waits about a minute), and there's one more
   thing to deploy.
2. **Static page plus a scheduled plan.** GitHub Pages, with Actions running the planner
   every 30 min. It never sleeps, but there are no settings and plans can be about 30 min
   old.
3. **Streamlit with the map embedded.** Least work, but it keeps Streamlit's slow, sleepy
   servers.

## Design

### Server (`src/rebalancer/web/`)

FastAPI, served by uvicorn. It's a thin layer over `app_core`:

- `GET /` and static files: the page.
- `POST /api/plan` `{zone, vans, minutes, use_model}`: fetches live counts
  (`fetch_live`), calls `live_plan` and returns JSON with stations (id, name, lat, lon,
  bikes, docks, status label), moves (van, order, from, to, bikes, pickup/arrive/deadline
  minutes), score, demand source, and the time of the counts used. Plans are cached for
  60 s per settings, so repeated clicks don't re-solve.
- `GET /api/zones`: zone names, centres and radii (from `ZONES`), so the page can draw the
  planning area.
- `GET /api/replay/{morning}`: the prebuilt replay data for a recorded morning.
- Errors return a clear message and status. The page shows them; it doesn't crash.

The solver time limit stays as in the app (`APP_SOLVER_LIMIT_S`). A Space is faster than
Streamlit, so the limit can be tuned later from measurements.

### Page (`web/`)

A plain HTML/JS page with no build step, grown out of the sample and split into a few files
(map style, layers, live feed, replay, UI). MapLibre and deck.gl load from a CDN with pinned
versions, the same as in the sample.

- The Live now towers read Citi Bike's public feed directly from the browser, refreshing
  every 30 s. The server isn't needed for counts.
- The plan panel posts to `/api/plan` and draws the arcs and move list. It shows
  "Planned at 11:16 on counts from 11:15".
- Replay mode loads `/api/replay/...` and plays it as the sample does.
- Accessibility: the controls are real buttons, reduced motion is respected, and the
  timeline works from the keyboard.

### Replay data

`build_data.py` moves out of the prototype into a script that runs in CI (a workflow step),
reads the recorded instance files plus the streets file, and writes one JSON per recorded
morning. That JSON is published with the app. The streets file is fetched from NYC Open Data
during that CI step, never on the Mac.

### Deploy

- A Dockerfile at the repo root runs `uvicorn rebalancer.web.app:app`. It deploys to a
  Hugging Face Space with `HF_TOKEN` as a Space secret.
- A GitHub Actions workflow pushes to the Space on a push to `main` (needs a write token for
  the Space as a GitHub secret).
- Streamlit stays up until the new app is live and checked. Then the README link switches
  and the Streamlit app is retired (its code is removed in a later change).

### Tests

- API tests with FastAPI's TestClient: the plan endpoint with stubbed feeds (normal,
  weather unavailable, model not approved, feed down), plus zones and replay.
- Replay builder: unit tests for routing and the ride simulation's totals (rides per station
  match the predicted riders within tolerance; no ride without a bike, no return to a full
  dock).
- Page: a headless browser smoke test in CI that loads the page, checks for no console
  errors, checks that towers render, and checks that a plan request draws arcs.
- The existing suite stays green.

### Milestones (each gets a check before the next)

1. Server and plan API, tested, running locally.
2. Page: Live now plus the plan panel, against the local server.
3. Replay mode with the CI-built data.
4. Deploy to the Space plus the smoke test in CI. Check it live.
5. Switch the README and retire Streamlit.

## Left to the builder

- File split of the page, exact panel layout, arc styling.
- Cache details, and the exact JSON field names.
- Station history for the click card in Live now (from what the page has seen since it
  opened).
