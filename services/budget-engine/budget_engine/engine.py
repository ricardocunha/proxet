"""Budget rules as a pure function. No I/O, no logging."""

from collections import defaultdict

from budget_engine.models import BudgetResult, EvaluateRequest, EvaluateResponse, TransactionInput


def _in_month(row: TransactionInput, month: str) -> bool:
    year, number = (int(part) for part in month.split("-"))
    return row.date.year == year and row.date.month == number


def _subtree(category_id: str, children: dict[str, list[str]]) -> set[str]:
    found = {category_id}
    for child in children[category_id]:
        found |= _subtree(child, children)
    return found


def evaluate(request: EvaluateRequest) -> EvaluateResponse:
    children: dict[str, list[str]] = defaultdict(list)
    for category in request.categories:
        if category.parent_id is not None:
            children[category.parent_id].append(category.id)

    notified = set(request.notified_budget_ids)
    results = []
    for budget in request.budgets:
        subtree = _subtree(budget.category_id, children)
        spent = -sum(
            row.amount_minor
            for row in request.transactions
            if row.amount_minor < 0 and _in_month(row, request.month) and row.category_id in subtree
        )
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
