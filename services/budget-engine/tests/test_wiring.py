"""Packaging, scripts, CI and ignore rules for the budget engine."""

import json
import re
import subprocess
import sys
import tomllib

import pytest

from tests.paths import REPO_ROOT, SERVICE_DIR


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


# AC19: scripts and CI wiring

BASE_CHECK = "pnpm run typecheck && pnpm run lint && pnpm run test && pnpm run test:e2e"


def _scripts() -> dict[str, str]:
    return json.loads((REPO_ROOT / "package.json").read_text())["scripts"]


def test_ac19_test_py_script_chains_ruff_format_and_pytest_from_the_service():
    assert _scripts()["test:py"] == (
        "cd services/budget-engine && uv run ruff check . && uv run ruff format --check . "
        "&& uv run pytest -q"
    )


def test_ac19_check_script_is_unchanged():
    assert _scripts()["check"] == BASE_CHECK


def _check_job_section() -> str:
    text = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text()
    start = text.index("\n  check:\n")
    end = text.index("\n  docker:\n")
    return text[start:end]


def test_ac19_ci_check_job_installs_uv_pinned_to_a_major_version():
    assert re.search(r"uses: astral-sh/setup-uv@v\d+\s*$", _check_job_section(), re.MULTILINE)


def test_ac19_ci_check_job_runs_test_py():
    assert "run: pnpm run test:py" in _check_job_section()


# AC20: ignore rules

IGNORED = [".venv", ".pytest_cache", ".ruff_cache", ".hypothesis"]


@pytest.mark.parametrize("directory", IGNORED)
def test_ac20_root_gitignore_ignores_python_tool_output(directory):
    path = f"services/budget-engine/{directory}/x"
    assert subprocess.run(["git", "check-ignore", "-q", path], cwd=REPO_ROOT).returncode == 0
    # The tools write their own .gitignore inside these directories; require the root rule.
    verbose = subprocess.run(
        ["git", "check-ignore", "-v", path], cwd=REPO_ROOT, capture_output=True, text=True
    )
    assert verbose.stdout.split(":", 1)[0] == ".gitignore"
