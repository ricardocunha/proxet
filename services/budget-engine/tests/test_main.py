"""AC16: the local entry point binds to loopback by default."""

import json

import pytest
import uvicorn

from budget_engine.__main__ import main
from tests.paths import REPO_ROOT


@pytest.fixture
def uvicorn_calls(monkeypatch) -> list[tuple[tuple, dict]]:
    calls: list[tuple[tuple, dict]] = []
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: calls.append((args, kwargs)))
    return calls


def test_ac16_defaults_to_loopback_port_8001_without_access_log(uvicorn_calls):
    main([])
    [(_, kwargs)] = uvicorn_calls
    assert kwargs["host"] == "127.0.0.1"
    assert kwargs["port"] == 8001
    assert kwargs["access_log"] is False


def test_ac16_host_and_port_can_be_overridden(uvicorn_calls):
    main(["--host", "0.0.0.0", "--port", "9100"])
    [(_, kwargs)] = uvicorn_calls
    assert (kwargs["host"], kwargs["port"], kwargs["access_log"]) == ("0.0.0.0", 9100, False)


def test_ac16_serves_the_budget_engine_app(uvicorn_calls):
    main([])
    [(args, kwargs)] = uvicorn_calls
    target = args[0] if args else kwargs["app"]
    assert target == "budget_engine.app:app"


def test_ac16_engine_script_starts_the_service_with_uv():
    scripts = json.loads((REPO_ROOT / "package.json").read_text())["scripts"]
    engine = scripts["engine"]
    assert "uv run" in engine
    assert "python -m budget_engine" in engine
    assert "services/budget-engine" in engine
