"""Browser smoke test for the 3D city page, in headless Chromium with software WebGL.

    python tests/smoke/page_smoke.py BASE_URL [--screenshot out.png] [--channel chrome]

Needs `playwright` (with Chromium installed) and `pillow`. It isn't collected by pytest:
it runs in the deploy workflow, against the built image and then the live Space.
Exits 0 when every check passes, 1 with a plain list of what failed.
"""

from __future__ import annotations

import argparse
import io
import json
import sys
import time
import urllib.request

CHROMIUM_ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
MIN_TOWERS = 1500  # Citi Bike has ~2,500 stations; far fewer means the live feed failed


def zones_ok(base: str) -> str | None:
    try:
        with urllib.request.urlopen(base + "/api/zones", timeout=30) as r:
            names = {z["name"] for z in json.load(r)}
    except Exception as exc:  # noqa: BLE001 - report any failure in plain words
        return f"/api/zones failed: {exc}"
    return None if "midtown" in names else f"/api/zones has no midtown: {sorted(names)}"


def distinct_colours(png: bytes) -> int:
    from PIL import Image

    img = Image.open(io.BytesIO(png)).convert("RGB").resize((320, 200))
    return len(set(img.getdata()))


def run(base: str, screenshot: str | None, channel: str | None = None) -> list[str]:
    from playwright.sync_api import TimeoutError as Timeout
    from playwright.sync_api import sync_playwright

    failures: list[str] = []
    if err := zones_ok(base):
        return [err]

    errors: list[str] = []
    plan_503 = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=CHROMIUM_ARGS, channel=channel)
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))
        page.on("pageerror", lambda e: errors.append(f"page error: {e}"))
        page.on(
            "response",
            lambda r: r.status == 503 and "/api/plan" in r.url and plan_503.append(r.url),
        )
        failed_urls: list[str] = []
        page.on("response", lambda r: r.status >= 400 and failed_urls.append(f"{r.status} {r.url}"))
        body = page.locator("body")

        def data(name: str) -> int:
            return int(body.get_attribute(f"data-{name}") or 0)

        def check(label: str, fn) -> bool:
            try:
                fn()
                print(f"ok    {label}")
                return True
            except (AssertionError, Timeout) as exc:
                failures.append(f"{label}: {exc}".strip())
                print(f"FAIL  {label}: {exc}")
                return False

        def loaded():
            page.goto(base + "/", wait_until="domcontentloaded")
            page.wait_for_selector("body[data-ready='1']", state="attached", timeout=60000)
            page.wait_for_function(
                f"+document.body.dataset.towers > {MIN_TOWERS}", timeout=60000, polling=500
            )

        if not check("page loads and draws the live towers", loaded):
            browser.close()
            return failures
        page.wait_for_timeout(4000)  # let map tiles and towers finish drawing

        def not_blank():
            # one full-page shot, with time to spare: CI draws in software, slowly
            png = page.screenshot(path=screenshot, timeout=120000)
            n = distinct_colours(png)
            assert n >= 50, f"the map looks blank ({n} colours)"

        check("the map canvas isn't blank", not_blank)

        def plan(use_model: bool):
            def go():
                page.locator("#planner").evaluate("d => d.open = true")
                page.locator("#model").set_checked(use_model)
                page.locator("#plan").click()
                page.wait_for_function(
                    "document.querySelector('#plan').textContent === 'Plan'"
                    " && (!document.querySelector('#result').hidden"
                    " || !document.querySelector('#plan-err').hidden)",
                    timeout=90000,
                    polling=500,
                )
                err = page.locator("#plan-err")
                if err.is_visible():
                    text = err.text_content() or ""
                    assert text.strip(), "an empty error message"
                    print(f"      (planner said: {text.strip()})")
                else:
                    assert page.locator("#moves li").count() >= 1, "no move list"

            return go

        check("plan with averages: a plan or a clear message", plan(False))
        check("plan with the model: a plan or a clear message", plan(True))

        def replay():
            assert page.locator("#modes").is_visible(), "no Replay switch (no replay files)"
            page.locator("[data-mode=replay]").click()
            page.wait_for_selector("body.replay", timeout=20000)
            assert page.locator("#sim").is_visible(), "the 'Simulated riders' note isn't shown"
            start = page.locator("#clock").text_content()
            page.wait_for_timeout(3500)
            assert data("riders") > 0, "no riders on the road"
            assert page.locator("#clock").text_content() != start, "the replay clock didn't move"

        check("replay plays, labelled as simulated", replay)

        def back_to_live():
            page.locator("[data-mode=live]").click()
            page.wait_for_function(
                "!document.body.classList.contains('replay')"
                " && document.body.dataset.riders === '0'",
                timeout=60000,  # software WebGL on CI draws a frame every few seconds
                polling=200,
            )
            assert data("towers") > MIN_TOWERS, "live towers didn't come back"

        check("Live now clears every simulated rider", back_to_live)

        def console_clean():
            bad = [e for e in errors if not (plan_503 and "503" in e)]
            urls = [u for u in failed_urls if "/api/plan" not in u]
            assert not bad, "; ".join(bad[:5]) + (
                f" (failed: {', '.join(urls[:5])})" if urls else ""
            )

        check("no console errors", console_clean)
        browser.close()
    return failures


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base_url")
    parser.add_argument("--screenshot")
    parser.add_argument("--channel", help="a browser installed on this machine, e.g. chrome")
    args = parser.parse_args()
    t0 = time.monotonic()
    failures = run(args.base_url.rstrip("/"), args.screenshot, args.channel)
    print(f"\n{'PASSED' if not failures else 'FAILED'} in {time.monotonic() - t0:.0f} s")
    for f in failures:
        print(f" - {f}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
