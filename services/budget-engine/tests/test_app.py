"""HTTP behaviour of the budget engine through FastAPI's TestClient."""

from fastapi.testclient import TestClient

from budget_engine.app import app
from tests.builders import budget, category, payload, row
from tests.design_example import design_example
from tests.test_engine import deep_chain

client = TestClient(app)


def test_ac2_health_returns_ok():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_ac9_empty_request_returns_200_with_no_results():
    response = client.post(
        "/v1/evaluate",
        json={
            "contract_version": 1,
            "month": "2026-12",
            "categories": [],
            "budgets": [],
            "transactions": [],
            "notified_budget_ids": [],
        },
    )
    assert response.status_code == 200
    assert response.json() == {"contract_version": 1, "month": "2026-12", "results": []}


def test_ac3_design_example_over_http():
    request, expected = design_example()
    response = client.post("/v1/evaluate", json=request)
    assert response.status_code == 200
    assert response.json() == expected


def test_ac10_ignored_rows_still_return_200():
    body = payload(
        categories=[category("orphan", "not-in-request")],
        budgets=[budget("b-1", "orphan", 100)],
        transactions=[row(None, -5), row("unknown", -7), row("orphan", -9)],
    )
    response = client.post("/v1/evaluate", json=body)
    assert response.status_code == 200
    assert response.json()["results"][0]["spent_minor"] == 9


def test_ac11_two_thousand_deep_chain_over_http():
    response = client.post("/v1/evaluate", json=deep_chain())
    assert response.status_code == 200
    assert response.json()["results"][0]["spent_minor"] == 250
