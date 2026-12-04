"""AC18: the shared v1 contract cases, checked through HTTP and through evaluate().

Issue 2 reads the same files from TypeScript, so a field change on either side fails.
"""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from budget_engine.app import app
from tests.builders import run
from tests.paths import CASES_DIR

CASE_KEYS = {"name", "request", "status", "response"}


def discover_cases(directory: Path) -> list[Path]:
    if not directory.is_dir():
        raise AssertionError(f"contract case directory is missing: {directory}")
    cases = sorted(directory.glob("*.json"))
    if not cases:
        raise AssertionError(f"no contract cases found in {directory}")
    return cases


def _load(path: Path) -> dict:
    return json.loads(path.read_text())


def _cases() -> list[Path]:
    try:
        return discover_cases(CASES_DIR)
    except AssertionError:
        return []


CASES = _cases()
IDS = [path.stem for path in CASES]


def test_ac18_cases_are_found():
    assert discover_cases(CASES_DIR)


def test_ac18_discovery_fails_when_directory_is_missing(tmp_path):
    with pytest.raises(AssertionError, match="missing"):
        discover_cases(tmp_path / "nope")


def test_ac18_discovery_fails_when_directory_is_empty(tmp_path):
    with pytest.raises(AssertionError, match="no contract cases"):
        discover_cases(tmp_path)


@pytest.mark.parametrize("path", CASES, ids=IDS)
def test_ac18_case_file_has_exactly_the_contract_keys(path):
    case = _load(path)
    assert set(case) == CASE_KEYS
    assert isinstance(case["name"], str) and case["name"]
    assert isinstance(case["request"], dict)
    assert case["status"] in (200, 422)
    assert isinstance(case["response"], dict)


@pytest.mark.parametrize("path", CASES, ids=IDS)
def test_ac18_case_over_http(path):
    case = _load(path)
    response = TestClient(app).post("/v1/evaluate", json=case["request"])
    assert response.status_code == case["status"]
    assert response.json() == case["response"]


@pytest.mark.parametrize(
    "path", [p for p in CASES if _load(p)["status"] == 200], ids=lambda p: p.stem
)
def test_ac18_case_through_evaluate(path):
    case = _load(path)
    assert run(case["request"]) == case["response"]


REQUIRED = [
    "design-example",
    "refunds-and-zero-ignored",
    "month-boundaries",
    "exactly-at-limit",
    "one-unit-over",
    "parent-and-child-over",
    "over-already-notified",
    "unknown-and-null-category-ignored",
    "no-budgets",
    "parent-loop",
    "invalid-contract-version",
]


def test_ac18_required_cases_exist():
    assert set(REQUIRED) <= {path.stem for path in CASES}
