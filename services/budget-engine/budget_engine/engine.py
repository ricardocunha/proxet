"""Budget rules as a pure function. No I/O, no logging."""

from budget_engine.models import BudgetResult, EvaluateRequest, EvaluateResponse


def evaluate(request: EvaluateRequest) -> EvaluateResponse:
    results = []
    for budget in request.budgets:
        spent = -sum(
            row.amount_minor
            for row in request.transactions
            if row.amount_minor < 0 and row.category_id == budget.category_id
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
