"""Issue #13: evaluation work grows linearly with the request, so one large tree is cheap."""

import datetime as dt

import pytest

from budget_engine.engine import evaluate
from budget_engine.models import BudgetInput, CategoryInput, EvaluateRequest, TransactionInput
from tests.builders import budget, category, payload, results_by_id, row

# AC-3: a 30,000-category chain rolls every expense up to the root


def chain(length: int) -> dict:
    """``n0`` is the root, ``n{i}`` is parented to ``n{i-1}``, and ``n{i}`` spends ``i + 1``."""
    categories = [category("n0")] + [category(f"n{i}", f"n{i - 1}") for i in range(1, length)]
    return payload(
        categories=categories,
        budgets=[budget("b-root", "n0", 100), budget("b-mid", "n15000", 100)],
        transactions=[row(f"n{i}", -(i + 1)) for i in range(length)],
    )


def test_ac3_thirty_thousand_chain_rolls_every_expense_up():
    results = results_by_id(chain(30_000))
    # 1 + 2 + ... + 30,000
    assert results["b-root"]["spent_minor"] == 450_015_000
    # n15000 and its descendants spend 15,001 + ... + 30,000
    assert results["b-mid"]["spent_minor"] == 337_507_500


# AC-4: rollup work is bounded by a constant times (categories + transactions)

WORK_PER_ITEM = 20


class WorkExceeded(Exception):
    pass


class CountingId(str):
    """A category id that counts every hash of itself, i.e. every dict or set operation on it.

    Hashing is the unit of work of the rollup: each parent-link step, membership test and
    total update hashes an id. Once the count passes the budget the evaluation is stopped,
    so a quadratic engine fails fast instead of running for hours.
    """

    __slots__ = ()
    counter = {"hashes": 0, "budget": 0}

    def __hash__(self) -> int:
        CountingId.counter["hashes"] += 1
        if CountingId.counter["hashes"] > CountingId.counter["budget"]:
            raise WorkExceeded(CountingId.counter["hashes"])
        return str.__hash__(self)

    def __eq__(self, other: object) -> bool:
        return str.__eq__(self, other)


def counted_chain(length: int) -> EvaluateRequest:
    """The AC-3 chain shape with every id a CountingId (built without validation, which
    would turn the ids back into plain strings)."""
    ids = [CountingId(f"n{i}") for i in range(length)]
    day = dt.date(2026, 12, 15)
    return EvaluateRequest.model_construct(
        contract_version=1,
        month="2026-12",
        categories=[
            CategoryInput.model_construct(id=ids[i], parent_id=ids[i - 1] if i else None)
            for i in range(length)
        ],
        budgets=[BudgetInput.model_construct(id="b-root", category_id=ids[0], limit_minor=100)],
        transactions=[
            TransactionInput.model_construct(category_id=ids[i], amount_minor=-1, date=day)
            for i in range(length)
        ],
        notified_budget_ids=[],
    )


@pytest.mark.parametrize("length", [10_000, 30_000])
def test_ac4_rollup_work_is_linear_in_categories_plus_transactions(length):
    request = counted_chain(length)
    bound = WORK_PER_ITEM * (len(request.categories) + len(request.transactions))
    CountingId.counter.update(hashes=0, budget=bound)
    try:
        response = evaluate(request)
    except WorkExceeded as exc:
        pytest.fail(f"rollup hashed ids more than {bound} times ({exc.args[0]}) for {length}")
    assert response.results[0].spent_minor == length
    assert CountingId.counter["hashes"] <= bound
