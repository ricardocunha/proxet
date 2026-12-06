"""HTTP behaviour of the budget engine through FastAPI's TestClient."""

import threading
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout

import pytest
from fastapi.testclient import TestClient

import budget_engine.app as app_module
from budget_engine.app import app
from budget_engine.engine import evaluate
from tests.builders import budget, category, payload, row
from tests.design_example import design_example
from tests.test_engine import deep_chain

client = TestClient(app)

# Upper bound on any wait in the concurrency test, so it fails instead of hanging.
GUARD_SECONDS = 5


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


# Issue #13: an evaluation in progress does not block other requests


def test_health_answers_while_an_evaluation_is_in_progress(monkeypatch):
    started = threading.Event()
    release = threading.Event()

    def blocking_evaluate(request):
        started.set()
        release.wait(timeout=GUARD_SECONDS)
        return evaluate(request)

    monkeypatch.setattr(app_module, "evaluate", blocking_evaluate)
    with TestClient(app) as shared, ThreadPoolExecutor(max_workers=2) as pool:
        try:
            in_flight = pool.submit(shared.post, "/v1/evaluate", json=design_example()[0])
            assert started.wait(timeout=GUARD_SECONDS), "evaluation never started"
            health = pool.submit(shared.get, "/health")
            try:
                response = health.result(timeout=GUARD_SECONDS)
            except FuturesTimeout:
                pytest.fail("/health did not answer while an evaluation was in progress")
            assert response.status_code == 200
            assert response.json() == {"status": "ok"}
            assert not in_flight.done()
        finally:
            release.set()
        assert in_flight.result(timeout=GUARD_SECONDS).status_code == 200


def test_engine_failure_off_the_event_loop_returns_500(monkeypatch):
    def failing_evaluate(_request):
        raise RuntimeError("boom")

    monkeypatch.setattr(app_module, "evaluate", failing_evaluate)
    with TestClient(app, raise_server_exceptions=False) as shared:
        response = shared.post("/v1/evaluate", json=design_example()[0])
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "internal_error"
