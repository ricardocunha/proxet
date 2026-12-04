"""HTTP wrapper around the budget engine: validation, routing and logging."""

from fastapi import FastAPI

from budget_engine.engine import evaluate
from budget_engine.models import EvaluateRequest, EvaluateResponse

app = FastAPI(title="budget-engine", version="1")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/v1/evaluate")
def evaluate_budgets(request: EvaluateRequest) -> EvaluateResponse:
    return evaluate(request)
