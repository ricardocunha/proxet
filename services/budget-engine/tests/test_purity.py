"""AC14 (b, c, d) and AC13: the engine is stateless, pure, and carries no identifiers."""

import ast

from fastapi.testclient import TestClient

from budget_engine.app import app
from budget_engine.models import BudgetInput, CategoryInput, EvaluateRequest, TransactionInput
from tests.builders import budget, category, payload, row
from tests.paths import SERVICE_DIR

ALLOWED_ENGINE_IMPORTS = {
    "budget_engine.models",
    "__future__",
    "collections",
    "dataclasses",
    "datetime",
    "decimal",
    "itertools",
    "typing",
}


def _request_a() -> dict:
    return payload(
        categories=[category("a"), category("b", "a")],
        budgets=[budget("b-1", "a", 1_000)],
        transactions=[row("b", -1_500)],
    )


def _request_b() -> dict:
    return payload(
        categories=[category("x")],
        budgets=[budget("b-9", "x", 50)],
        transactions=[row("x", -20)],
        notified_budget_ids=["b-9"],
    )


def test_ac14b_same_request_gives_same_response_after_another_request():
    client = TestClient(app)
    first = client.post("/v1/evaluate", json=_request_a())
    client.post("/v1/evaluate", json=_request_b())
    again = client.post("/v1/evaluate", json=_request_a())
    assert first.status_code == 200
    assert first.json() == again.json()


def _imported_modules(source: str) -> set[str]:
    modules: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                modules.add("budget_engine." + (node.module or ""))
            else:
                modules.add(node.module or "")
    return modules


def test_ac14c_engine_imports_only_the_allowlist():
    source = (SERVICE_DIR / "budget_engine" / "engine.py").read_text()
    assert _imported_modules(source) <= ALLOWED_ENGINE_IMPORTS


def test_ac14c_import_check_catches_forbidden_modules():
    for forbidden in ("import logging", "import os", "from pathlib import Path", "import fastapi"):
        assert not _imported_modules(forbidden) <= ALLOWED_ENGINE_IMPORTS


def test_ac14d_serving_a_request_writes_no_files(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    response = TestClient(app).post("/v1/evaluate", json=_request_a())
    assert response.status_code == 200
    assert list(tmp_path.iterdir()) == []


# AC13: versioned response and no identifiers

REQUEST_FIELDS = {
    EvaluateRequest: {
        "contract_version",
        "month",
        "categories",
        "budgets",
        "transactions",
        "notified_budget_ids",
    },
    CategoryInput: {"id", "parent_id"},
    BudgetInput: {"id", "category_id", "limit_minor"},
    TransactionInput: {"category_id", "amount_minor", "date"},
}


def test_ac13_request_models_have_exactly_the_allowlisted_fields():
    for model, allowed in REQUEST_FIELDS.items():
        assert set(model.model_json_schema()["properties"]) == allowed, model.__name__


def test_ac13_nested_request_schemas_are_the_allowlisted_models():
    defs = EvaluateRequest.model_json_schema()["$defs"]
    assert set(defs) == {"CategoryInput", "BudgetInput", "TransactionInput"}
    for name, schema in defs.items():
        model = {m.__name__: m for m in REQUEST_FIELDS}[name]
        assert set(schema["properties"]) == REQUEST_FIELDS[model]


def test_ac13_every_200_response_has_contract_version_1():
    client = TestClient(app)
    for body in (_request_a(), _request_b(), payload()):
        response = client.post("/v1/evaluate", json=body)
        assert response.status_code == 200
        assert response.json()["contract_version"] == 1
