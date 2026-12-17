"""The Hugging Face Space bundle (deploy/space): what gets uploaded, and the app's address."""

import importlib.util
from pathlib import Path

ROOT = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("deploy", ROOT / "deploy/space/deploy.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


def test_space_url_follows_hugging_face_naming():
    assert deploy.space_url("RokuRocks/citibike-van-planner") == (
        "https://rokurocks-citibike-van-planner.hf.space"
    )
    assert deploy.space_url("A_b/c.d") == "https://a-b-c-d.hf.space"


def test_bundle_has_the_space_files_and_the_app(tmp_path):
    deploy.assemble(tmp_path)
    assert (tmp_path / "src/rebalancer/web/static/index.html").exists()
    assert list((tmp_path / "src/rebalancer/web/replay").glob("*.json"))
    assert not list(tmp_path.rglob("__pycache__"))
    readme = (tmp_path / "README.md").read_text()
    assert "sdk: docker" in readme and "app_port: 7860" in readme
    docker = (tmp_path / "Dockerfile").read_text()
    assert "useradd -m -u 1000 user" in docker and 'CMD ["web-app"]' in docker
    assert (tmp_path / "uv.lock").exists() and (tmp_path / "pyproject.toml").exists()
