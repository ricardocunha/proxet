"""Budget rules as a pure function. No I/O, no logging.

Loop rule: a category's in-month spending counts once toward itself and once toward each
distinct ancestor reached by following ``parent_id``, stopping at null, at an id not in
the request, or at an id already reached. So every member of a parent loop shares one
total: everything that flows into the loop. The rollup computes this iteratively in
O(categories + transactions), with no recursion: it peels leaves first, passing each
subtree total to its parent, and then gives each remaining loop its shared total.
"""

from collections import defaultdict, deque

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
    """Spending per category including every category in its subtree (loop rule applied).

    Runs in O(categories + transactions) with no recursion. Parent links form a functional
    graph (at most one parent each), so the categories are trees hanging off either a root or
    a loop. Leaves are peeled first (Kahn's order), each passing its subtree total to its
    parent. What is left once no leaf remains is exactly the loops. Every loop member reaches
    every other, so all of them get one shared total: everything that flows into the loop.
    """
    parent_of: dict[str, str] = {}
    for category in request.categories:
        parent_id = category.parent_id
        if parent_id is not None:
            parent_of[category.id] = parent_id
    ids = [category.id for category in request.categories]
    known = set(ids)
    parent_of = {child: parent for child, parent in parent_of.items() if parent in known}

    children_left: dict[str, int] = dict.fromkeys(ids, 0)
    for parent in parent_of.values():
        children_left[parent] += 1

    totals: dict[str, int] = dict.fromkeys(ids, 0)
    for category_id, amount in _spent_by_category(request).items():
        totals[category_id] += amount

    leaves = deque(category_id for category_id in ids if children_left[category_id] == 0)
    while leaves:
        child = leaves.popleft()
        parent = parent_of.get(child)
        if parent is None:
            continue
        totals[parent] += totals[child]
        children_left[parent] -= 1
        if children_left[parent] == 0:
            leaves.append(parent)

    for start in ids:
        if children_left[start] == 0:
            continue
        loop = [start]
        children_left[start] = 0
        current = parent_of[start]
        while current != start:
            loop.append(current)
            children_left[current] = 0
            current = parent_of[current]
        shared = sum(totals[member] for member in loop)
        for member in loop:
            totals[member] = shared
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
