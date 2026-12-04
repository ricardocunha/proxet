# ADR 0001: budget rules in a stateless Python engine

- **Status:** accepted
- **Date:** 2026-12-04
- **Design:** `docs/design/budgets.md`

## Context

`TASK.md` asks for monthly category budgets. The hiring team asked for the backend logic to be in Python, as a small service next to the app, if feasible. They also said the TypeScript stack is acceptable if Python creates unnecessary friction.

The app is TanStack Start on Node. Its database is PGlite inside the Node process in dev, test, and E2E, and optionally Postgres through `DATABASE_URL` in production (`src/db/index.ts`). No other process can connect to PGlite. Every user-owned table must be added by hand to export, account deletion, ownership checks, and their tests (`docs/architecture/current-state.md`, section 7).

## Decision

Put the budget rules in a stateless Python HTTP service, the budget engine. The TypeScript server calls it with one month of category ids, signed amounts, and dates, and gets back spent, remaining, status, and whether an email is due.

TypeScript keeps everything with side effects or user identity: the database, the session, ownership checks, plan limits, the ledger of sent emails, sending email, and compliance. The engine stores nothing and receives no personal identifiers.

## Options considered

1. **Stateless engine called by TypeScript.** Chosen.
2. **Python owns its own store.** Rejected. User data would live in two stores. Export and account deletion would span a network call, so deletion would no longer be one database transaction. An engine outage would block budget edits and stall the deletion sweep.
3. **All TypeScript.** Rejected for now, because it does not meet the hiring team's request. It is the simplest option and the fallback.
4. **Python reads the app database directly.** Rejected. PGlite has no network port, so it would work only in production, and dev and production would diverge.

## Consequences

- User data stays in one store. The compliance work is the same as for an all-TypeScript feature.
- Transaction writes never wait for the engine. An outage pauses spending figures and delays emails until the hourly sweep. Budget edits keep working.
- The rules are a pure function, tested with pytest and Hypothesis. A shared set of JSON contract cases is checked by both languages, so a field change on one side fails a test.
- The Python part is small, roughly one module of rules plus an HTTP wrapper. Most of the feature is still TypeScript.
- Dev, CI, E2E, and Docker need a second runtime and a second process. `pnpm run check` must start the engine for E2E and run the Python tests.
- The engine has no authentication and relies on network isolation.

## When to revisit

- If the hiring team drops the Python request, port `engine.py` to a TypeScript module and run the same contract cases against it. Then remove the service.
- If budgets need history, forecasts, or other heavier computation, the engine is the place for it, and the contract gets a new version.
