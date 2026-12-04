"""AC15: logs carry method, path, status and duration only, never request data."""

import logging

import pytest
from fastapi.testclient import TestClient

import budget_engine.app as app_module
from tests.builders import budget, category, payload, row

SENTINEL_ID = "SENTINEL-7f3a9c"
SENTINEL_AMOUNT = -424242
ACCESS_LOGGER = "budget_engine.access"


def _carrying_sentinels() -> dict:
    return payload(
        categories=[category(SENTINEL_ID), category("c-2", SENTINEL_ID)],
        budgets=[budget("b-1", SENTINEL_ID, 1_000)],
        transactions=[
            row(SENTINEL_ID, SENTINEL_AMOUNT),
            row("c-2", -1),
            row(None, -2),
        ],
        notified_budget_ids=[SENTINEL_ID],
    )


def _invalid_carrying_sentinels() -> dict:
    body = _carrying_sentinels()
    body["transactions"][0]["amount_minor"] = f"{SENTINEL_AMOUNT}"
    body["user_id"] = SENTINEL_ID
    return body


def _boom(_request):
    raise RuntimeError(f"boom {SENTINEL_ID} {SENTINEL_AMOUNT}")


@pytest.fixture
def logs(caplog):
    caplog.set_level(logging.DEBUG)
    return caplog


@pytest.fixture
def client():
    return TestClient(app_module.app, raise_server_exceptions=False)


def _assert_no_sentinels(caplog) -> None:
    for record in caplog.records:
        text = record.getMessage() + " " + repr(record.args)
        assert SENTINEL_ID not in text, record.name
        assert str(SENTINEL_AMOUNT) not in text, record.name
    assert SENTINEL_ID not in caplog.text
    assert str(SENTINEL_AMOUNT) not in caplog.text


def _access_records(caplog) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == ACCESS_LOGGER]


def _assert_one_access_record(caplog, status: int) -> None:
    [record] = _access_records(caplog)
    method, path, logged_status, duration_ms = record.args
    assert (method, path, logged_status) == ("POST", "/v1/evaluate", status)
    assert isinstance(duration_ms, float) and duration_ms >= 0
    assert len(record.args) == 4


def test_ac15_valid_request_logs_one_access_record_and_no_request_data(logs, client):
    response = client.post("/v1/evaluate", json=_carrying_sentinels())
    assert response.status_code == 200
    _assert_one_access_record(logs, 200)
    _assert_no_sentinels(logs)


def test_ac15_invalid_request_logs_one_access_record_and_no_request_data(logs, client):
    response = client.post("/v1/evaluate", json=_invalid_carrying_sentinels())
    assert response.status_code == 422
    _assert_one_access_record(logs, 422)
    _assert_no_sentinels(logs)


def test_ac15_engine_failure_returns_500_and_logs_type_and_counts(logs, client, monkeypatch):
    monkeypatch.setattr(app_module, "evaluate", _boom)
    response = client.post("/v1/evaluate", json=_carrying_sentinels())
    assert response.status_code == 500
    assert response.json() == {"error": {"code": "internal_error", "detail": "internal error"}}
    _assert_one_access_record(logs, 500)
    errors = [r for r in logs.records if r.levelno >= logging.ERROR]
    assert len(errors) == 1
    message = errors[0].getMessage()
    assert "RuntimeError" in message
    assert "categories=2" in message
    assert "budgets=1" in message
    assert "transactions=3" in message
    _assert_no_sentinels(logs)


def test_ac15_health_is_logged_as_one_access_record(logs, client):
    client.get("/health")
    [record] = _access_records(logs)
    assert record.args[:3] == ("GET", "/health", 200)
