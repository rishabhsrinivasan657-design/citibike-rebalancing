"""Upload the 3D app to its Hugging Face Space and wait until it runs.

    python deploy/space/deploy.py    (run by .github/workflows/deploy.yml)

Env: HF_SPACE ("owner/name"), HF_SPACE_TOKEN (write), HF_TOKEN (read-only; becomes the
Space's secret, so the server can load the station averages and the model).
Writes `url=https://<owner>-<name>.hf.space` to $GITHUB_OUTPUT.
"""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WAIT_S = 15 * 60


def space_url(space: str) -> str:
    host = space.replace("/", "-").replace("_", "-").replace(".", "-").lower()
    return f"https://{host}.hf.space"


def assemble(into: Path) -> None:
    """The Space's files: its own Dockerfile and README, plus what the image builds from."""
    shutil.copy(ROOT / "deploy/space/Dockerfile", into / "Dockerfile")
    shutil.copy(ROOT / "deploy/space/README.md", into / "README.md")
    for name in ("pyproject.toml", "uv.lock"):
        shutil.copy(ROOT / name, into / name)
    shutil.copytree(ROOT / "src", into / "src", ignore=shutil.ignore_patterns("__pycache__"))


def main() -> None:
    from huggingface_hub import HfApi

    space, write, read = (os.environ.get(k) for k in ("HF_SPACE", "HF_SPACE_TOKEN", "HF_TOKEN"))
    if not (space and write and read):
        sys.exit("HF_SPACE, HF_SPACE_TOKEN and HF_TOKEN must all be set")
    api = HfApi(token=write)
    api.create_repo(space, repo_type="space", space_sdk="docker", exist_ok=True)
    api.add_space_secret(space, "HF_TOKEN", read)

    sha = os.environ.get("GITHUB_SHA", "local")[:7]
    with tempfile.TemporaryDirectory() as tmp:
        assemble(Path(tmp))
        api.upload_folder(
            repo_id=space,
            repo_type="space",
            folder_path=tmp,
            delete_patterns="*",  # files gone from the repo are removed from the Space too
            commit_message=f"Deploy {sha}",
        )
    print(f"Uploaded {sha} to {space}; waiting for it to build and start")

    deadline = time.monotonic() + WAIT_S
    stage = None
    while time.monotonic() < deadline:
        runtime = api.get_space_runtime(space)
        if runtime.stage != stage:
            stage = runtime.stage
            print(f"  {time.strftime('%H:%M:%S')} {stage}")
        if stage == "RUNNING":
            break
        if stage in {"BUILD_ERROR", "RUNTIME_ERROR", "CONFIG_ERROR", "NO_APP_FILE"}:
            sys.exit(f"The Space failed: {runtime.raw}")
        time.sleep(15)
    else:
        sys.exit(f"The Space wasn't running after {WAIT_S // 60} minutes (last stage: {stage})")

    url = space_url(space)
    print(f"Running: {url}")
    if out := os.environ.get("GITHUB_OUTPUT"):
        with open(out, "a") as f:
            f.write(f"url={url}\n")


if __name__ == "__main__":
    main()
