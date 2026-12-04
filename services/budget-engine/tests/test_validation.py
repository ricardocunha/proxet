"""AC12: every invalid request returns 422 with the contract's error body."""

import json
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

from budget_engine.app import app
from tests.builders import budget, category, payload, row

client = TestClient(app)


def _valid() -> dict[str, Any]:
    return payload(
        categories=[category("food"), category("fruit", "food")],
        budgets=[budget("b-1", "food", 1_000)],
        transactions=[row("fruit", -100, "2026-12-03")],
    )


def _with(change: Callable[[dict[str, Any]], None]) -> str:
    body = _valid()
    change(body)
    return json.dumps(body)


def _set(path: tuple, value: Any) -> Callable[[dict[str, Any]], None]:
    def change(body: dict[str, Any]) -> None:
        target = body
        for key in path[:-1]:
            target = target[key]
        target[path[-1]] = value

    return change


def _delete(key: str) -> Callable[[dict[str, Any]], None]:
    return lambda body: body.pop(key)


def _append(key: str, item: dict[str, Any]) -> Callable[[dict[str, Any]], None]:
    return lambda body: body[key].append(item)


INVALID = {
    "contract_version 2": _with(_set(("contract_version",), 2)),
    "contract_version 0": _with(_set(("contract_version",), 0)),
    "contract_version string": _with(_set(("contract_version",), "1")),
    "contract_version missing": _with(_delete("contract_version")),
    "month 2026-13": _with(_set(("month",), "2026-13")),
    "month 2026-1": _with(_set(("month",), "2026-1")),
    "month 26-12": _with(_set(("month",), "26-12")),
    "month 2026/12": _with(_set(("month",), "2026/12")),
    "date 2026-02-30": _with(_set(("transactions", 0, "date"), "2026-02-30")),
    "date 2026-12-3": _with(_set(("transactions", 0, "date"), "2026-12-3")),
    "date 03-12-2026": _with(_set(("transactions", 0, "date"), "03-12-2026")),
    "duplicate category id": _with(_append("categories", category("food"))),
    "duplicate budget id": _with(_append("budgets", budget("b-1", "fruit"))),
    "limit 0": _with(_set(("budgets", 0, "limit_minor"), 0)),
    "limit -1": _with(_set(("budgets", 0, "limit_minor"), -1)),
    "limit 100.5": _with(_set(("budgets", 0, "limit_minor"), 100.5)),
    "limit string": _with(_set(("budgets", 0, "limit_minor"), "100")),
    "limit true": _with(_set(("budgets", 0, "limit_minor"), True)),
    "amount 1.5": _with(_set(("transactions", 0, "amount_minor"), 1.5)),
    "amount -100.0": _with(_set(("transactions", 0, "amount_minor"), -100.0)),
    "amount string": _with(_set(("transactions", 0, "amount_minor"), "-100")),
    "amount false": _with(_set(("transactions", 0, "amount_minor"), False)),
    "budget on unknown category": _with(_append("budgets", budget("b-2", "not-a-category"))),
    "not JSON": '{"contract_version": 1, "month": ',
    "JSON array": json.dumps([_valid()]),
    "unknown top-level field": _with(_set(("user_id",), "u-1")),
    "unknown category field": _with(_set(("categories", 0, "name"), "Food")),
    "unknown budget field": _with(_set(("budgets", 0, "account"), "acc-1")),
    "unknown transaction field": _with(_set(("transactions", 0, "description"), "Lunch")),
}


def test_ac12_the_valid_base_request_is_accepted():
    assert client.post("/v1/evaluate", json=_valid()).status_code == 200


def test_ac12_float_amounts_survive_json_encoding():
    """-100.0 must reach the server as a JSON float, not be normalised to an integer."""
    assert '"amount_minor": -100.0' in INVALID["amount -100.0"]


@pytest.mark.parametrize("raw", INVALID.values(), ids=INVALID.keys())
def test_ac12_invalid_request_returns_contract_422(raw):
    response = client.post(
        "/v1/evaluate", content=raw, headers={"content-type": "application/json"}
    )
    assert response.status_code == 422
    body = response.json()
    assert list(body) == ["error"]
    assert body["error"]["code"] == "invalid_request"
    assert isinstance(body["error"]["detail"], str) and body["error"]["detail"]
