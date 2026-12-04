# Flow: over-budget email

At most one over-budget email per budget per UTC month. Code: `src/server/budget-alerts.server.ts`. The engine decides which budgets are over (`docs/flows/evaluate-budgets.md`); the `budget_notifications` ledger decides whether an email goes out.

## Check after a write

```mermaid
sequenceDiagram
    participant W as Writer (e.g. createTransaction)
    participant A as budget-alerts.server.ts
    participant DB as Database
    participant E as Budget engine
    participant M as sendEmail
    W->>DB: write commits
    W-)A: scheduleBudgetAlertCheck(userId), not awaited
    A->>DB: any budget for this user?
    alt no budgets
        A-->>A: return, no engine call
    else has budgets
        A->>DB: this month's ledger budget ids
        A->>E: evaluateBudgets(request with notified_budget_ids)
        E-->>A: results
        A->>DB: user email and email_verified_at
        loop each result with notify
            A->>DB: INSERT ledger row ON CONFLICT DO NOTHING
            alt claimed and recipient
                A->>M: sendEmail
                M--xA: on failure, delete the claimed row
            end
        end
    end
```

## Steps

1. A writer calls `scheduleBudgetAlertCheck(userId)` after its last write, on the success path. It returns `undefined` at once; a failure is logged (`errorType`, `userId`) and never reaches the caller.
2. `checkBudgetAlerts` returns without calling the engine when the user has no budgets.
3. It loads the budget ids that have a ledger row for the UTC month (`utcMonth`), any outcome, and sends them as `notified_budget_ids` in the request built by `buildEngineRequest`.
4. If the engine is unavailable or throws, it logs a warning with the user id and returns `engineAvailable: false`. Nothing is recorded; a later check or the sweep retries.
5. For each result with `notify`, it inserts one ledger row with `ON CONFLICT (budget_id, month) DO NOTHING RETURNING`. The row already carries the final outcome: `sent` if the user has `users.email` and `email_verified_at`, else `no_recipient`. A call that inserts nothing does nothing more, so parallel checks send one email.
6. Only a claimer with a recipient sends. Subject and body come from `m.email_budget_over_subject` and `m.email_budget_over_body` (category, month, limit, spent, over, link `${env.email.baseUrl}/budgets`). The body ends its call to action with "Raise the limit or review your spending: {link}". No transaction description is used.
7. If the send throws, the claimed row is deleted so the next check or sweep retries, and the error class name is logged.

## Writers that trigger the check

| Function | File | When |
|---|---|---|
| `createTransaction`, `updateTransaction` | `transactions.functions.ts` | after the write (not on the "nothing to update" return) |
| `confirmImport` (in `streamConfirmImport`) | `imports.functions.ts` | only when rows were inserted, before the `complete` chunk |
| `saveReceiptAndLink` | `receipts.functions.ts` | after the transaction is created or linked |
| `applyRuleToExisting`, `reCategorizeTransactions` | `categorization.functions.ts` | when `updated > 0` |
| `updateCategory` | `categories.functions.ts` | after the update |
| `deleteCategory` | `categories.functions.ts` | only on success with `reassignToCategoryId` set |

Transaction deletes, import-batch deletes and budget CRUD never send.

## Deleting a budget

`deleteBudgetForUser` (`src/server/budgets.server.ts`) runs in one `db.transaction`: it deletes the budget's `budget_notifications` rows (filtered by `budget_id` and `user_id`), then the budget (filtered by `id` and `user_id`). A missing or foreign id returns `BUDGET_NOT_FOUND` and removes nothing. `deleteCategoryForUser` and `hardDeleteUser` also delete ledger rows before budgets.

## Suppression

A budget created, or whose limit is lowered, while already over gets no email that month. `suppressIfOver` (`src/server/budgets.server.ts`) runs after `createBudgetForUser`'s transaction commits (the `FOR UPDATE` lock is not held during the engine call) and after a successful `updateBudgetLimitForUser`. It asks the engine and, if the written budget is `over`, inserts a `suppressed` row with `onConflictDoNothing`, which keeps an existing `sent` or `no_recipient` row. It always makes the engine call, even when the month has no spending. If the engine is down or anything fails, it logs a warning, writes nothing and the budget write still succeeds.

## Hourly sweep

`runBudgetAlertSweep` runs `checkBudgetAlerts` for every user with a budget, one at a time, and returns `{ users, failed, claimed, sent }`. A failure for one user is logged and the sweep moves on. `ensureMaintenanceLoop` (`src/server/maintenance.server.ts`) runs it hourly beside `runComplianceSweep`, each with its own `.catch`; test mode never arms the loop. `POST /test-run-budget-sweep` (`src/routes/test-run-budget-sweep.ts`) runs one pass and returns 404 unless `TEST_MODE === "1"`.

## Logging

Only ids, the month and counts. Send failures log the error class name, not its message, because a provider error can echo the address or body (`tests/budget-alerts.test.ts`, "logging").

## Cost

Not measured. By construction: each trigger write adds one indexed `budgets` select for a user with no budgets; for a user with budgets it adds one engine request in the background. Budget create and update add one engine call on the request path (client timeout 2000 ms), always, including a month with no spending. The sweep makes one engine call per user with budgets per hour. To measure, time `checkBudgetAlerts` against a seeded user.

## Trade-offs

- **One insert carries the final outcome, not insert-then-update.** The recipient is known before the claim, so the claim stays one statement. Revisit if the outcome needs facts learned after the send.
- **Suppression after the commit, not inside the create transaction.** Awaiting the engine inside would hold the user-row lock during an HTTP call. Cost: a crash between commit and suppression can allow one email.
- **Claim before send.** Guarantees at most one email. Cost: a crash between claim and send loses the email.
- **`suppressIfOver` always calls the engine, even in a month with no spending.** A skip for empty months saved one call but was a workaround that special-cased the engine's answer. Cost: every budget create and limit update waits on one engine call (up to the 2000 ms timeout when the engine is down). Revisit if create latency matters.
- **Delete ledger rows with the budget in code, not `ON DELETE CASCADE`.** Every foreign key in the schema is `no action`, and the explicit delete keeps the `user_id` filter on both statements. Cost: each new delete path for budgets must remember the ledger. Revisit if a fourth path appears.
- **Known limits** (`docs/design/budgets.md` section 12): delayed email while the engine is down (up to an hour after it returns), missed suppression while the engine is down, UTC month.
