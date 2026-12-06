# Budget engine

A second process next to the Node app: a stateless Python 3.12 service (managed by uv) in `services/budget-engine/`. It takes one user's categories, budgets and transactions for one month and returns, per budget, the spent amount, remaining amount, status and whether to notify. Contract v1 is in `docs/design/budgets.md` section 3. Why Python: `docs/adr/0001-python-budget-engine.md`.

The Node app calls it from `src/server/budget-engine.server.ts` (`evaluateBudgets`, with the request built by `buildEngineRequest`), used by `getBudgetsOverviewForUser` in `src/server/budgets.server.ts`, by `checkBudgetAlerts` in `src/server/budget-alerts.server.ts` and by `suppressIfOver` in `budgets.server.ts`. The client never throws: a timeout (default 2000 ms), a network error, a non-200 status, a bad body, or a response whose month or budget ids do not match the request all mean "engine unavailable", and the overview then returns limits with null figures. Budget delete does not call the engine. Budget create and update call it only through `suppressIfOver`, which makes one engine call every time, even in a month with no spending.

`notified_budget_ids` has two sources. `checkBudgetAlerts` fills it with the budget ids that have a `budget_notifications` row for the month, whatever the outcome. `getBudgetsOverviewForUser` and `suppressIfOver` send `[]`. The engine's `notify` is advice: the real "one per budget per month" guard is the conflict-guarded insert into the ledger (`docs/flows/budget-alerts.md`).

```mermaid
flowchart LR
    Client["Node app: src/server/budget-engine.server.ts"]
    subgraph Engine["services/budget-engine/budget_engine"]
        App["app.py: routes, 422/500 bodies, access log"]
        Models["models.py: contract v1 models"]
        Core["engine.py: evaluate()"]
    end
    Cases["contracts/budget-engine/v1/cases/*.json"]
    Client -->|"POST /v1/evaluate"| App
    App -->|"model_validate_json"| Models
    App -->|"EvaluateRequest"| Core
    Core -->|"EvaluateResponse"| App
    Cases -.->|"run by tests over HTTP and through evaluate"| App
```

## Components

- `budget_engine/engine.py:evaluate` is pure. No I/O and no logging. It imports only `collections` and `budget_engine.models`; `tests/test_purity.py` checks this with an AST allowlist.
- `budget_engine/models.py` holds the Pydantic v2 models: `CategoryInput`, `BudgetInput`, `TransactionInput`, `EvaluateRequest`, `BudgetResult`, `EvaluateResponse`. Request models forbid extra fields. Money is `StrictInt` minor units (`limit_minor` > 0). `contract_version` must be the int 1 (a before-validator rejects `"1"` and booleans, because Pydantic cannot set `strict` on a `Literal`). Duplicate category or budget ids, and budgets pointing at a missing category, are rejected.
- `budget_engine/app.py` is the FastAPI app: `GET /health`, `POST /v1/evaluate`, and middleware that writes one access record per request. `/v1/evaluate` parses the body on the event loop, then runs `evaluate` with `await run_in_threadpool(evaluate, parsed)` (starlette's pool, anyio default of 40 threads), so `GET /health` and other requests are answered while a large evaluation runs. `app.py` looks `evaluate` up when the request runs, so tests can monkeypatch it.
- `budget_engine/__main__.py:main` starts uvicorn with `--host` (default 127.0.0.1) and `--port` (default 8001), `access_log=False`. The image passes `--host 0.0.0.0`; the default stays on loopback.
- `services/budget-engine/Dockerfile` builds the production image (non-root, runtime dependencies only), pushed by CI as `ghcr.io/<repo>/budget-engine`. It has no authentication: run it only on an internal network shared with the app, never on a host port. See `docs/runbooks/deploy.md`.
- `contracts/budget-engine/v1/cases/*.json`: 11 cases with keys `{name, request, status, response}`. `tests/test_contract.py` runs each over HTTP and through `evaluate`. On the TypeScript side, `tests/budget-engine-contract.test.ts` parses every case with the Zod request and response schemas and checks that `buildEngineRequest` reproduces `parent-and-child-over.json` from seeded rows.

## Responses and logging

- Invalid body: 422 `{"error":{"code":"invalid_request","detail":...}}`. The detail lists field location and message, never input values.
- Exception in `evaluate`: 500 `{"error":{"code":"internal_error","detail":"internal error"}}`. One error record with the exception type name and the counts of budgets, categories and transactions. No traceback, since one could contain request values.
- Access record on logger `budget_engine.access`, args `(method, path, status, duration_ms)`. Request and response bodies are never logged.

## Trade-offs

- **Raw body through `model_validate_json`, not FastAPI body binding.** Bad JSON, a JSON array and schema errors all give the one 422 shape. Cost: the request schema does not appear in the generated OpenAPI. Revisit if clients need the OpenAPI schema.
- **Leaf-peeling rollup with one shared total per loop, not an ancestor walk per category.** The walk was O(categories with spending x depth): 4.5 s at 10,000 deep and 86 s at 30,000 (see `docs/flows/evaluate-budgets.md`). Parent links are a functional graph, so peeling leaves in Kahn order is linear and the leftover nodes are the loops. Rejected: memoised recursion (hits Python's recursion limit on 30,000+ chains), an explicit-stack DFS with cycle colouring (works, harder to read), and caps on size or depth (a user's tree must still evaluate). Revisit if the loop rule changes.
- **Thread pool, not process pool or more workers.** The pool keeps the event loop free, so `/health` stays responsive. `evaluate` is CPU-bound and shares the GIL, so concurrent large requests do not run faster. With a 15,000-category request started 50 ms earlier, `GET /health` took a median of 11.7 s (max 30.0 s) before and 0.001 to 0.042 s (max 0.002 to 0.145 s) after, on a loaded machine. Revisit if throughput for concurrent large requests matters.
- **Error details without input values.** A 422 body cannot echo payload data.

See `docs/flows/evaluate-budgets.md` for the calculation and `docs/flows/budgets-overview.md` for the Node-side flow.
