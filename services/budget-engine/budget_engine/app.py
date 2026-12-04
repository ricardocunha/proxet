"""HTTP wrapper around the budget engine: validation, routing and logging."""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from budget_engine.engine import evaluate
from budget_engine.models import EvaluateRequest

app = FastAPI(title="budget-engine", version="1")


def _error(status: int, code: str, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "detail": detail}})


def _describe(errors: list[dict]) -> str:
    """One line per problem: field location and message, never the offending input value."""
    parts = []
    for error in errors:
        location = ".".join(str(part) for part in error.get("loc", ()) if part != "body")
        parts.append(f"{location}: {error['msg']}" if location else error["msg"])
    return "; ".join(parts) or "invalid request"


@app.exception_handler(RequestValidationError)
async def _request_validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    return _error(422, "invalid_request", _describe(list(exc.errors())))


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/v1/evaluate")
async def evaluate_budgets(request: Request) -> JSONResponse:
    raw = await request.body()
    try:
        parsed = EvaluateRequest.model_validate_json(raw)
    except ValidationError as exc:
        return _error(422, "invalid_request", _describe(exc.errors(include_input=False)))
    return JSONResponse(content=evaluate(parsed).model_dump(mode="json"))
