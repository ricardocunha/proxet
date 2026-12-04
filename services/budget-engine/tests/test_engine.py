"""Budget rules, tested against the pure evaluate() function."""

import copy

from budget_engine.engine import evaluate
from budget_engine.models import EvaluateRequest
from tests.builders import budget, category, payload, results_by_id, row, run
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


# AC5: subtree rollup

THREE_LEVELS = [category("root"), category("child", "root"), category("grandchild", "child")]
ONE_BUDGET_PER_LEVEL = [
    budget("b-root", "root", 100_000),
    budget("b-child", "child", 100_000),
    budget("b-grandchild", "grandchild", 100_000),
]


def test_ac5_grandchild_expense_counts_at_every_level():
    body = payload(
        categories=THREE_LEVELS,
        budgets=ONE_BUDGET_PER_LEVEL,
        transactions=[row("grandchild", -700)],
    )
    spent = {k: v["spent_minor"] for k, v in results_by_id(body).items()}
    assert spent == {"b-root": 700, "b-child": 700, "b-grandchild": 700}


def test_ac5_root_expense_does_not_count_toward_descendants():
    body = payload(
        categories=THREE_LEVELS,
        budgets=ONE_BUDGET_PER_LEVEL,
        transactions=[row("root", -900)],
    )
    spent = {k: v["spent_minor"] for k, v in results_by_id(body).items()}
    assert spent == {"b-root": 900, "b-child": 0, "b-grandchild": 0}


def test_ac5_parent_and_child_both_over_with_their_own_figures():
    body = payload(
        categories=THREE_LEVELS,
        budgets=[budget("b-root", "root", 1_000), budget("b-child", "child", 400)],
        transactions=[row("child", -500), row("root", -600)],
    )
    results = results_by_id(body)
    assert results["b-root"] == {
        "budget_id": "b-root",
        "limit_minor": 1_000,
        "spent_minor": 1_100,
        "remaining_minor": -100,
        "status": "over",
        "notify": True,
    }
    assert results["b-child"] == {
        "budget_id": "b-child",
        "limit_minor": 400,
        "spent_minor": 500,
        "remaining_minor": -100,
        "status": "over",
        "notify": True,
    }


# AC8: notify


def _notify(spent: int, notified: list[str]) -> bool:
    body = payload(
        categories=[category("food")],
        budgets=[budget("b-1", "food", 1_000)],
        transactions=[row("food", -spent)],
        notified_budget_ids=notified,
    )
    return run(body)["results"][0]["notify"]


def test_ac8_over_and_not_notified_notifies():
    assert _notify(1_001, []) is True


def test_ac8_over_and_already_notified_does_not_notify():
    assert _notify(1_001, ["b-1"]) is False


def test_ac8_within_and_not_notified_does_not_notify():
    assert _notify(1_000, []) is False


def test_ac8_unrelated_notified_id_changes_nothing():
    assert _notify(1_001, ["some-other-budget"]) is True
    assert _notify(500, ["some-other-budget"]) is False


# AC10: ignored rows


def test_ac10_null_category_row_adds_nothing():
    body = payload(
        categories=[category("food")],
        budgets=[budget("b-1", "food")],
        transactions=[row(None, -5_000), row("food", -10)],
    )
    assert run(body)["results"][0]["spent_minor"] == 10


def test_ac10_unknown_category_row_adds_nothing():
    body = payload(
        categories=[category("food")],
        budgets=[budget("b-1", "food")],
        transactions=[row("deleted-category", -5_000), row("food", -10)],
    )
    assert run(body)["results"][0]["spent_minor"] == 10


def test_ac10_dangling_parent_makes_a_root():
    body = payload(
        categories=[category("orphan", "not-in-request"), category("kid", "orphan")],
        budgets=[budget("b-orphan", "orphan"), budget("b-kid", "kid")],
        transactions=[row("kid", -40), row("orphan", -2), row("not-in-request", -999)],
    )
    spent = {k: v["spent_minor"] for k, v in results_by_id(body).items()}
    assert spent == {"b-orphan": 42, "b-kid": 40}


# AC11: malformed trees terminate


def _spent(categories: list[dict], expenses: dict[str, int]) -> dict[str, int]:
    body = payload(
        categories=categories,
        budgets=[budget(f"b-{c['id']}", c["id"], 10**9) for c in categories],
        transactions=[row(cid, -amount) for cid, amount in expenses.items()],
    )
    return {k.removeprefix("b-"): v["spent_minor"] for k, v in results_by_id(body).items()}


def test_ac11_two_node_loop_each_includes_the_other():
    spent = _spent([category("A", "B"), category("B", "A")], {"A": 3, "B": 5})
    assert spent == {"A": 8, "B": 8}


def test_ac11_self_parented_category_has_only_itself_in_its_ancestry():
    spent = _spent([category("S", "S"), category("T", "S")], {"S": 1, "T": 20})
    assert spent == {"S": 21, "T": 20}


def test_ac11_three_node_loop_with_a_tail():
    categories = [
        category("P", "Q"),
        category("Q", "R"),
        category("R", "P"),
        category("T1", "P"),
        category("T2", "T1"),
    ]
    expenses = {"P": 1, "Q": 10, "R": 100, "T1": 1_000, "T2": 10_000}
    assert _spent(categories, expenses) == {
        "P": 11_111,
        "Q": 11_111,
        "R": 11_111,
        "T1": 11_000,
        "T2": 10_000,
    }


def deep_chain(depth: int = 2_000) -> dict:
    categories = [category("n0")] + [category(f"n{i}", f"n{i - 1}") for i in range(1, depth)]
    return payload(
        categories=categories,
        budgets=[budget("b-root", "n0", 100)],
        transactions=[row(f"n{depth - 1}", -250)],
    )


def test_ac11_two_thousand_deep_chain_counts_the_leaf():
    [result] = run(deep_chain())["results"]
    assert result["spent_minor"] == 250
    assert result["status"] == "over"
