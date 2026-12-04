# Flow: budgets overview and budget CRUD

How the Node app turns stored budgets into the figures a user sees. The calculation itself is in `docs/flows/evaluate-budgets.md`. No route or page calls this yet: `git diff main --stat -- src/routes` is empty for this change.

```mermaid
sequenceDiagram
    participant F as budgets.functions.ts
    participant B as budgets.server.ts
    participant R as budget-engine.server.ts
    participant DB as Database
    participant E as Budget engine
    F->>F: getBudgetsOverview: requireUserId()
    F->>B: getBudgetsOverviewForUser(userId)
    B->>DB: budgets joined with categories, by user_id
    alt no budgets
        B-->>F: empty list, no engine call
    else has budgets
        B->>R: buildEngineRequest(userId, month, db)
        R->>DB: categories, budgets, in-month categorized transactions
        B->>R: evaluateBudgets(request)
        R->>E: POST /v1/evaluate
        E-->>R: results
        R-->>B: ok, or ok false
        B-->>F: limits joined with figures
    end
```

## Steps

1. `src/server/budgets.functions.ts` exports `getBudgetsOverview` (GET), `createBudget`, `updateBudgetLimit` and `deleteBudget` (POST, Zod `inputValidator`). Each handler calls `requireUserId()` and delegates to `budgets.server.ts`.
2. `getBudgetsOverviewForUser` uses the UTC month from `monthStart(now)` (`YYYY-MM`). With no budgets it returns an empty list and makes no HTTP call.
3. `budget-engine.server.ts:buildEngineRequest` runs three queries, all filtered by `user_id`: categories, budgets (ordered by `created_at`, then `id`), and transactions with a category in the month. The request holds ids, amounts and dates only (no names, email, account data or descriptions). `notified_budget_ids` is `[]`.
4. `evaluateBudgets` posts to `${BUDGET_ENGINE_URL}/v1/evaluate` with `AbortSignal.timeout` (default `DEFAULT_ENGINE_TIMEOUT_MS = 2000`). It validates the response with `engineResponseSchema` and checks that the month and the budget ids, in order, match the request. It never throws and logs no bodies.
5. On any failure (including a throwing injected engine) the overview logs a warning with the user id only and returns every budget with its limit, null `spentMinor`/`remainingMinor` figures and `engineAvailable: false`.

## CRUD

- Limits go through `parseLimit` (`parseAmountToMinor`, range 1 to 2,000,000,000 minor units). Error codes: `invalid_limit`, `not_found`, `budget_exists`, `budget_limit_reached` (with `limit`).
- Create: one transaction. Lock the user row (`FOR UPDATE`), `ownedEntityExists("category", ..., tx)`, `checkBudgetLimit`, insert with `ON CONFLICT DO NOTHING` on `(user_id, category_id)`; an empty insert result is `budget_exists`.
- Update and delete filter by `id` and `user_id` in one statement. A budget of another user gives the same `not_found` as a missing id.
- Delete does not call the engine. Create and update call `suppressIfOver` after the write, which can record a `suppressed` ledger row (`docs/flows/budget-alerts.md`); it never fails the write.
- Deleting a category deletes the budgets on it and on its subcategories (`categories.server.ts:deleteCategoryForUser`).

## Trade-offs

- **Row lock, not serializable isolation or the unique index.** Serializable needs retry handling. The unique index limits one budget per category but does not limit the count. Cost: create takes a lock on the user row. Revisit if budget creation becomes frequent per user.
- **`ON CONFLICT DO NOTHING`, not catching error 23505.** Inside a transaction a caught unique violation aborts it, and drizzle wraps the driver error.
- **Any mismatch means unavailable, not a partial answer.** The contract returns results in request order, so drift is treated as a fault.
- **Short timeout.** A hung engine delays the overview by at most the timeout (2000 ms default); the page degrades instead of failing. Latency of a normal call is not measured yet.
