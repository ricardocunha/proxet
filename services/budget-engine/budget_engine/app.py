"""HTTP wrapper around the budget engine: validation, routing and logging."""

from fastapi import FastAPI

app = FastAPI(title="budget-engine", version="1")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
