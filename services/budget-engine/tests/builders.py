"""Small builders for evaluate requests, so each test states only what matters to it."""

from typing import Any

from budget_engine.engine import evaluate
from budget_engine.models import EvaluateRequest

MONTH = "2026-12"


def category(id: str, parent_id: str | None = None) -> dict[str, Any]:
    return {"id": id, "parent_id": parent_id}


def budget(id: str, category_id: str, limit_minor: int = 10_000) -> dict[str, Any]:
    return {"id": id, "category_id": category_id, "limit_minor": limit_minor}


def row(category_id: str | None, amount_minor: int, date: str = "2026-12-15") -> dict[str, Any]:
    return {"category_id": category_id, "amount_minor": amount_minor, "date": date}


def payload(
    categories: list[dict[str, Any]] | None = None,
    budgets: list[dict[str, Any]] | None = None,
    transactions: list[dict[str, Any]] | None = None,
    notified_budget_ids: list[str] | None = None,
    month: str = MONTH,
) -> dict[str, Any]:
    return {
        "contract_version": 1,
        "month": month,
        "categories": categories or [],
        "budgets": budgets or [],
        "transactions": transactions or [],
        "notified_budget_ids": notified_budget_ids or [],
    }


def run(body: dict[str, Any]) -> dict[str, Any]:
    """Parse a request body and run the pure engine on it, returning the response as JSON data."""
    return evaluate(EvaluateRequest.model_validate(body)).model_dump(mode="json")


def results_by_id(body: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {r["budget_id"]: r for r in run(body)["results"]}
