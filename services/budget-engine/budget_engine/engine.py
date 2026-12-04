"""Budget rules as a pure function. No I/O, no logging."""

from budget_engine.models import BudgetResult, EvaluateRequest, EvaluateResponse, TransactionInput


def _in_month(row: TransactionInput, month: str) -> bool:
    year, number = (int(part) for part in month.split("-"))
    return row.date.year == year and row.date.month == number


def evaluate(request: EvaluateRequest) -> EvaluateResponse:
    results = []
    for budget in request.budgets:
        spent = -sum(
            row.amount_minor
            for row in request.transactions
            if row.amount_minor < 0
            and _in_month(row, request.month)
            and row.category_id == budget.category_id
        )
        results.append(
            BudgetResult(
                budget_id=budget.id,
                limit_minor=budget.limit_minor,
                spent_minor=spent,
                remaining_minor=budget.limit_minor - spent,
                status="over" if spent > budget.limit_minor else "within",
                notify=False,
            )
        )
    return EvaluateResponse(month=request.month, results=results)
