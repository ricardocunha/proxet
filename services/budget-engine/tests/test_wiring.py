"""Packaging, scripts, CI and ignore rules for the budget engine."""

import re
import sys
import tomllib

from tests.paths import SERVICE_DIR


def _requirement_names(requirements: list[str]) -> set[str]:
    return {re.split(r"[\s<>=!~;\[]", req, maxsplit=1)[0].lower() for req in requirements}


def _pyproject() -> dict:
    return tomllib.loads((SERVICE_DIR / "pyproject.toml").read_text())


def test_ac1_requires_python_admits_312_and_rejects_311():
    spec = _pyproject()["project"]["requires-python"]
    from packaging.specifiers import SpecifierSet

    specifier = SpecifierSet(spec)
    assert "3.12.0" in specifier
    assert "3.12.12" in specifier
    assert "3.11.9" not in specifier


def test_ac1_runtime_dependencies():
    project = _pyproject()["project"]
    assert {"fastapi", "pydantic", "uvicorn"} <= _requirement_names(project["dependencies"])
    pydantic = next(d for d in project["dependencies"] if d.lower().startswith("pydantic"))
    assert ">=2" in pydantic.replace(" ", "")


def test_ac1_dev_dependencies():
    dev = _pyproject()["dependency-groups"]["dev"]
    assert {"pytest", "hypothesis", "ruff"} <= _requirement_names(dev)


def test_ac1_lockfile_is_present():
    assert (SERVICE_DIR / "uv.lock").is_file()


def test_ac1_runs_on_python_312():
    assert sys.version_info[:2] == (3, 12)
