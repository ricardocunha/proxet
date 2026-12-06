"""HTTP wrapper around the budget engine: validation, routing and logging.

Logging rule (docs/design/budgets.md, section 8): one access record per request with
method, path, status and duration only. Request and response bodies are never logged.
An engine failure logs the exception type and the size of the request, nothing else.
"""

import logging
import time
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from budget_engine.engine import evaluate
from budget_engine.models import EvaluateRequest

logger = logging.getLogger("budget_engine")
access_logger = logging.getLogger("budget_engine.access")

app = FastAPI(title="budget-engine", version="1")


def _error(status: int, code: str, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "detail": detail}})


def _internal_error() -> JSONResponse:
    return _error(500, "internal_error", "internal error")


def _describe(errors: list[dict]) -> str:
    """One line per problem: field location and message, never the offending input value."""
    parts = []
    for error in errors:
        location = ".".join(str(part) for part in error.get("loc", ()) if part != "body")
        parts.append(f"{location}: {error['msg']}" if location else error["msg"])
    return "; ".join(parts) or "invalid request"


@app.middleware("http")
async def _access_log(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception as exc:  # last resort: the endpoint already handles engine failures
        logger.error("unhandled %s", type(exc).__name__)
        response = _internal_error()
    duration_ms = round((time.perf_counter() - started) * 1000, 3)
    access_logger.info(
        "%s %s %d %.1fms", request.method, request.url.path, response.status_code, duration_ms
    )
    return response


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
    try:
        # Off the event loop, so a large request never stalls /health or other users.
        result = await run_in_threadpool(evaluate, parsed)
    except Exception as exc:
        logger.error(
            "evaluate failed: %s categories=%d budgets=%d transactions=%d",
            type(exc).__name__,
            len(parsed.categories),
            len(parsed.budgets),
            len(parsed.transactions),
        )
        return _internal_error()
    return JSONResponse(content=result.model_dump(mode="json"))
