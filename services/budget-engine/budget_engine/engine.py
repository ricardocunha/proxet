"""Budget rules as a pure function. No I/O, no logging.

Spending rolls up from each category to its ancestors. The ancestor walk follows
``parent_id`` links and stops at null, at an id not in the request, or at an id it
has already visited, so loops and very deep chains terminate without recursion.
"""

from collections import defaultdict

from budget_engine.models import BudgetResult, EvaluateRequest, EvaluateResponse


def _spent_by_category(request: EvaluateRequest) -> dict[str, int]:
    """Expenses dated inside the month, summed per known category (positive numbers)."""
    year, number = (int(part) for part in request.month.split("-"))
    known = {category.id for category in request.categories}
    spent: dict[str, int] = defaultdict(int)
    for row in request.transactions:
        if (
            row.amount_minor < 0
            and row.category_id in known
            and row.date.year == year
            and row.date.month == number
        ):
            spent[row.category_id] -= row.amount_minor
    return spent


def _rolled_up(request: EvaluateRequest) -> dict[str, int]:
    """Spending per category including every category in its subtree (loop rule applied)."""
    parent_of = {category.id: category.parent_id for category in request.categories}
    totals: dict[str, int] = defaultdict(int)
    for category_id, amount in _spent_by_category(request).items():
        visited = {category_id}
        totals[category_id] += amount
        current = parent_of[category_id]
        while current is not None and current in parent_of and current not in visited:
            visited.add(current)
            totals[current] += amount
            current = parent_of[current]
    return totals


def evaluate(request: EvaluateRequest) -> EvaluateResponse:
    totals = _rolled_up(request)
    notified = set(request.notified_budget_ids)
    results = []
    for budget in request.budgets:
        spent = totals.get(budget.category_id, 0)
        over = spent > budget.limit_minor
        results.append(
            BudgetResult(
                budget_id=budget.id,
                limit_minor=budget.limit_minor,
                spent_minor=spent,
                remaining_minor=budget.limit_minor - spent,
                status="over" if over else "within",
                notify=over and budget.id not in notified,
            )
        )
    return EvaluateResponse(month=request.month, results=results)
