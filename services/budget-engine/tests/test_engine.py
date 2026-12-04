"""Budget rules, tested against the pure evaluate() function."""

import copy

from budget_engine.engine import evaluate
from budget_engine.models import EvaluateRequest
from tests.builders import budget, category, payload, row, run
from tests.design_example import design_example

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


# AC3: design example


def test_ac3_design_example_through_evaluate():
    request, expected = design_example()
    assert run(request) == expected


# AC7: status and remaining


def test_ac7_exactly_at_limit_is_within():
    body = payload(
        categories=[category("food")],
        budgets=[budget("b-1", "food", 10_000)],
        transactions=[row("food", -6_000), row("food", -4_000)],
    )
    [result] = run(body)["results"]
    assert result["spent_minor"] == 10_000
    assert result["remaining_minor"] == 0
    assert result["status"] == "within"


def test_ac7_one_minor_unit_over_is_over():
    body = payload(
        categories=[category("food")],
        budgets=[budget("b-1", "food", 10_000)],
        transactions=[row("food", -10_001)],
    )
    [result] = run(body)["results"]
    assert result["spent_minor"] == 10_001
    assert result["remaining_minor"] == -1
    assert result["status"] == "over"


def test_ac7_remaining_is_limit_minus_spent():
    body = payload(
        categories=[category("food")],
        budgets=[budget("b-1", "food", 7_500)],
        transactions=[row("food", -2_000)],
    )
    [result] = run(body)["results"]
    assert (result["limit_minor"], result["spent_minor"], result["remaining_minor"]) == (
        7_500,
        2_000,
        5_500,
    )


# AC4: only spending counts


def _food_spent(transactions: list[dict]) -> int:
    body = payload(
        categories=[category("food")],
        budgets=[budget("b-1", "food", 100_000)],
        transactions=transactions,
    )
    return run(body)["results"][0]["spent_minor"]


def test_ac4_refund_next_to_expense_is_ignored():
    assert _food_spent([row("food", -8_000), row("food", 5_000)]) == 8_000


def test_ac4_positive_rows_never_count():
    assert _food_spent([row("food", 5_000), row("food", 1)]) == 0


def test_ac4_zero_amount_rows_never_count():
    assert _food_spent([row("food", 0), row("food", -300), row("food", 0)]) == 300


# AC6: monthly window


def _spent_in(month: str, dates: list[str]) -> int:
    body = payload(
        month=month,
        categories=[category("food")],
        budgets=[budget("b-1", "food", 100_000)],
        transactions=[row("food", -100, date) for date in dates],
    )
    return run(body)["results"][0]["spent_minor"]


def test_ac6_first_and_last_day_of_month_count():
    assert _spent_in("2026-12", ["2026-12-01", "2026-12-31"]) == 200


def test_ac6_neighbouring_days_do_not_count():
    assert _spent_in("2026-12", ["2026-11-30", "2027-01-01"]) == 0


def test_ac6_same_month_of_another_year_does_not_count():
    assert _spent_in("2026-12", ["2025-12-15"]) == 0


def test_ac6_leap_day_counts_in_february_2028():
    assert _spent_in("2028-02", ["2028-02-29", "2028-03-01", "2028-01-31"]) == 100
