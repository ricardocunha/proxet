"""Budget rules as a pure function. No I/O, no logging."""

from budget_engine.models import BudgetResult, EvaluateRequest, EvaluateResponse


def evaluate(request: EvaluateRequest) -> EvaluateResponse:
    results = [
        BudgetResult(
            budget_id=budget.id,
            limit_minor=budget.limit_minor,
            spent_minor=0,
            remaining_minor=budget.limit_minor,
            status="within",
            notify=False,
        )
        for budget in request.budgets
    ]
    return EvaluateResponse(month=request.month, results=results)
