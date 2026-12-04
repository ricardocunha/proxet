"""Budget rules, tested against the pure evaluate() function."""

import copy

from budget_engine.engine import evaluate
from budget_engine.models import EvaluateRequest
from tests.builders import budget, category, payload, row, run


# AC9: results order and cardinality


def test_ac9_one_result_per_budget_in_request_order():
    body = payload(
        categories=[category("food"), category("fun")],
        budgets=[budget("b-2", "fun"), budget("b-1", "food"), budget("b-3", "food")],
    )
    assert [r["budget_id"] for r in run(body)["results"]] == ["b-2", "b-1", "b-3"]


def test_ac9_reversing_budgets_reverses_results():
    budgets = [budget("b-1", "food"), budget("b-2", "fun"), budget("b-3", "food")]
    forward = payload(categories=[category("food"), category("fun")], budgets=budgets)
    backward = payload(categories=[category("food"), category("fun")], budgets=budgets[::-1])
    assert run(backward)["results"] == run(forward)["results"][::-1]


def test_ac9_no_budgets_and_no_rows_gives_empty_results():
    assert run(payload())["results"] == []


def test_ac9_month_is_echoed():
    assert run(payload(month="2028-02"))["month"] == "2028-02"


# AC14: stateless and pure


def test_ac14a_evaluate_does_not_mutate_its_input():
    request = EvaluateRequest.model_validate(
        payload(
            categories=[category("a"), category("b", "a")],
            budgets=[budget("b-1", "a", 100)],
            transactions=[row("b", -500)],
            notified_budget_ids=["b-1"],
        )
    )
    before = copy.deepcopy(request)
    evaluate(request)
    assert request == before
