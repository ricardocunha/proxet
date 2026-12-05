# Budget engine

Stateless Python 3.12 service that evaluates every budget of one user for one month.
Design: `docs/design/budgets.md` (contract v1 in section 3). Decision: `docs/adr/0001-python-budget-engine.md`.

- `budget_engine/engine.py`: the rules, as the pure function `evaluate(EvaluateRequest) -> EvaluateResponse`.
- `budget_engine/models.py`: Pydantic v2 request and response models.
- `budget_engine/app.py`: FastAPI app with `POST /v1/evaluate` and `GET /health`.
- `contracts/budget-engine/v1/cases/` (repo root): shared contract cases, one JSON file per case.

## Run

From the repo root:

```sh
pnpm run engine                     # 127.0.0.1:8001
pnpm run engine --port 8101         # another port
```

Or from this directory: `uv run python -m budget_engine [--host HOST] [--port PORT]`.

## Docker

`Dockerfile` here builds the production image (`python:3.12-slim`, runtime dependencies only, non-root, binds `0.0.0.0:8001`). CI pushes it as `ghcr.io/<repo>/budget-engine`. The engine has no authentication, so run it only on a private network shared with the app and never publish its port. See `docs/runbooks/deploy.md`.

```sh
docker build -t budget-engine services/budget-engine   # from the repo root
```

## Test

From the repo root: `pnpm run test:py`. From this directory:

```sh
uv run ruff check .
uv run ruff format --check .
uv run pytest -q
```
