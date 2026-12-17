# 3D city app, step 4: deploy to a Hugging Face Space, with a browser smoke test

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The app runs online on a free Hugging Face Space. Every push to `main` goes through four
stages:
1. Build the exact image the Space will run.
2. Test that image in a real headless browser.
3. Deploy only if it passes.
4. Run the same browser test against the live Space.

**Architecture:** There's a new Space-only Dockerfile at `deploy/space/Dockerfile`. The root
`Dockerfile` belongs to docker-compose's collector and sink, so it isn't touched. The
`deploy.yml` workflow puts the Space's files together in a temp folder: the Dockerfile, a Space
README with its settings block, `pyproject.toml`, `uv.lock` and `src/`. It uploads them with
`huggingface_hub.upload_folder`. A Playwright script, `tests/smoke/page_smoke.py`, checks the
page: it loads, the towers render, a plan draws arcs, replay plays, and the console shows no
errors. It runs twice: against the container in CI, then against the live Space.

**Tech Stack:** Docker (python:3.12-slim + uv), Hugging Face Spaces (Docker SDK, port 7860),
GitHub Actions, Playwright (Chromium, software WebGL), huggingface_hub.

**Spec:** `docs/superpowers/specs/2026-12-15-city3d-design.md` (Deploy; Tests: page smoke test; milestone 4).

## Global Constraints

- **Nothing builds on your Mac:** no Docker build or browser install locally. All of it runs on GitHub's runners.
- **Root `Dockerfile` and `docker-compose.yml` stay unchanged.**
- **The Space runs as uid 1000.** The Hugging Face cache goes under `/home/user/.cache/huggingface`.
- **Port 7860**, which `main()` already defaults to.
- **Secrets never reach the page.** `HF_TOKEN` exists only as a Space secret and a GitHub secret. No token goes into the image or into any log.
- **Streamlit stays up.** The README link switches in step 5, not here.
- **No auto-merge, no extra triggers.** Deploy runs on: a push to `main` after CI passes, a finished `replay` run, or by hand.

## What you set up (once, before Task 3 can run)

1. **Create a Hugging Face write token.** Fine-grained, with write access to Spaces under your
   account (or classic "Write").
2. **Add it to GitHub** as the secret `HF_SPACE_TOKEN`
   (Settings → Secrets and variables → Actions).
3. **Add a GitHub variable** `HF_SPACE` set to the Space id, for example
   `RokuRocks/citibike-van-planner`.

The workflow creates the Space if it doesn't exist (Docker SDK, public, free CPU). It also copies
the existing read-only `HF_TOKEN` GitHub secret into the Space as a Space secret. So you don't
need to click through the Space settings. The Space is public, like the GitHub repo.

## Review Focus

- **The Space has no `HF_TOKEN`, or the model can't load.** The page still loads and shows live
  counts and replay. Plan shows the server's message, and nothing is left blank. The smoke test
  plans with the model off, then with it on, and accepts either a plan or the message.
- **First visit after 48 h idle (cold start).** Deploy waits up to 10 min for `/api/zones` to
  answer 200 before the live smoke test runs.
- **Software WebGL in headless Chromium.** If WebGL fails, the test must fail, not pass on a blank
  canvas. The page reports `data-towers`, and a screenshot pixel check confirms the canvas isn't
  one flat colour.
- **The bot's "Rebuild replay data" commit.** A push made with the default token starts no
  workflow, so deploy listens for the `replay` workflow finishing. New replay files go live
  without another push.
- **Two pushes close together.** `concurrency: deploy` queues them, and the newest commit wins.
  The upload deletes Space files that are no longer in the folder, so nothing stale stays behind.

---

### Task 1: Page readiness markers for tests

**Files:** Modify `src/rebalancer/web/static/app.js`. Test: `tests/web/logic.test.mjs` (no change; logic untouched).

The page sets attributes on `<body>`, updated with the readout every 200 ms (`hud()`):
- `data-ready="1"` once the map has loaded and the first frame is drawn.
- `data-towers=<n>`: stations drawn.
- `data-arcs=<n>`: arcs drawn.
- `data-riders=<n>`: riders on the road in replay; 0 in live.

The test reads these instead of reaching into deck.gl.

- [ ] Implement it, and run `node --check`. Check by hand in the local preview: after loading,
  `document.body.dataset` has `towers` > 2000 and `ready` is `1`.
- [ ] Commit: "Mark when the 3D page is ready, for tests".

### Task 2: Browser smoke test

**Files:** Create `tests/smoke/page_smoke.py`. It's a standalone script, not collected by pytest:
add `--ignore=tests/smoke` to the pytest options.

**Interfaces:** `python tests/smoke/page_smoke.py BASE_URL [--screenshot out.png]`. It exits 0 if
everything passes, and 1 with a plain list of failures otherwise.

Chromium is launched with `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`
on a 1280×800 viewport. The script checks, in order (each with a timeout):
1. `GET /api/zones` returns 200 and includes `midtown`.
2. The page loads, `data-ready=1` appears within 60 s, and `data-towers` > 1500. A count that low
   means the live feed failed, so the test fails.
3. A canvas screenshot has at least 50 distinct colours (it isn't blank).
4. Plan with the model off, 3 vans, 60 min. Within 60 s, either `data-arcs` ≥ 0 and `#result` is
   visible, or `#plan-err` is visible with text. Fail only if neither happens.
5. Plan with the model on: the same check.
6. Replay: click **Replay**. Within 20 s, `body.replay` is set and `#sim` is visible. After 3 s,
   `data-riders` > 0 and `#clock` has moved past 8:10.
7. Click **Live now**: `data-riders` is 0 and `body.replay` is gone.
8. Console errors: none, except 503s on `/api/plan`, which are allowed when step 4 or 5 showed
   `#plan-err`.

- [ ] Write the script. Run it against your local preview server, which needs only Playwright's
  existing install (`uv run --with playwright`; `demo-video` already uses it). Expected: exit 0.
  This is the one browser run on your Mac. It's light, and it's the same kind of run the demo
  video already does.
- [ ] Prove it can fail: point it at a server with the replay folder empty. Expected: step 6 fails.
- [ ] Commit: "Add a browser smoke test for the 3D page".

### Task 3: Space image and deploy workflow

**Files:**
- Create: `deploy/space/Dockerfile`
- Create: `deploy/space/README.md` (Space settings block, then a short description)
- Create: `.github/workflows/deploy.yml`
- Modify: `pyproject.toml` (pytest `addopts`: ignore `tests/smoke`)

`deploy/space/Dockerfile`:
- `FROM python:3.12-slim`, and uv copied from `ghcr.io/astral-sh/uv:0.5.11`, the same as the root Dockerfile.
- `useradd -m -u 1000 user`, `USER user`, `WORKDIR /home/user/app`.
- `ENV HOME=/home/user HF_HOME=/home/user/.cache/huggingface PATH=/home/user/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy`.
- Copy `pyproject.toml uv.lock README.md`, run `uv sync --frozen --no-dev --extra web --no-install-project`,
  copy `src`, then run `uv sync --frozen --no-dev --extra web`.
- `EXPOSE 7860`, `CMD ["web-app"]`.

`deploy/space/README.md` starts with this settings block:
```yaml
---
title: Citi Bike, right now
emoji: 🚲
colorFrom: blue
colorTo: green
sdk: docker
app_port: 7860
pinned: false
---
```

`deploy.yml` triggers:
- `workflow_run` of `ci` on `main` with `conclusion == success`.
- `workflow_run` of `replay` (completed, success).
- `workflow_dispatch`.

`concurrency: { group: deploy, cancel-in-progress: false }`. Permissions: `contents: read`.

Jobs:
1. **image** (ubuntu-latest, 30 min):
   1. Check out the triggering commit (`main`'s head for `workflow_run`).
   2. Build `deploy/space/Dockerfile` with the repo root as context.
   3. Run the container with `-e HF_TOKEN` (the read secret) and `-p 7860:7860`.
   4. Wait up to 120 s for `/api/zones`.
   5. Install Playwright Chromium and run `page_smoke.py http://localhost:7860 --screenshot image.png`.
   6. Upload the screenshot and `docker logs` as artifacts, on failure too.
2. **deploy** (needs `image`; skipped when `HF_SPACE_TOKEN` or the `HF_SPACE` variable is missing,
   with a notice saying which):
   1. Put together the folder: `deploy/space/Dockerfile` becomes `Dockerfile`, `deploy/space/README.md` becomes `README.md`, plus `pyproject.toml`, `uv.lock` and `src/` without `__pycache__`.
   2. In Python with `huggingface_hub`: `create_repo(HF_SPACE, repo_type="space", space_sdk="docker", exist_ok=True)`, then `add_space_secret(HF_SPACE, "HF_TOKEN", <read secret>)`.
   3. `upload_folder(..., delete_patterns="*", commit_message="Deploy <sha>")`.
   4. Poll `get_space_runtime` until `stage == RUNNING` (up to 15 min). If it reaches `BUILD_ERROR` or `RUNTIME_ERROR`, fail and print `HfApi().get_space_runtime(...).raw`.
3. **live** (needs `deploy`): wait for `https://<owner>-<name>.hf.space/api/zones` to answer 200 (up to 10 min).
   Run `page_smoke.py` against it and upload the screenshot. Write the Space URL to the job summary.

- [ ] Write the three files and the pytest change. Run `uv run pytest -q` and `ruff`. Expected: green, with smoke
  not collected.
- [ ] Validate the workflow: `gh workflow view` works after the push. Check the YAML with `uv run --with pyyaml`.
- [ ] Commit. Push only with your go-ahead.
- [ ] Before your secrets are in place: the **image** job runs and must pass, and **deploy** is skipped with
  its notice. That proves the image and the browser test on GitHub without touching Hugging Face.

### Task 4: Check it live (after you add the token and variable)

- [ ] Run `gh workflow run deploy.yml`. Expected: image, deploy and live all pass, and the job summary links the Space.
- [ ] Open the Space in the Browser pane and check by hand:
  - Live towers show.
  - A plan with the model on returns a plan. This is the first real check of the model path, since the Space has `HF_TOKEN`.
  - Replay plays.
  - Record how long the plan took, in seconds, compared with Streamlit's 25 s.
- [ ] Mark milestone 4 done in the spec. Record the measured plan time and whether
  `APP_SOLVER_LIMIT_S` (6 s) should change. Any change is a separate decision.

## Not in this step

- The README link switch and retiring Streamlit (step 5).
- A custom domain, or paid hardware that never sleeps.
