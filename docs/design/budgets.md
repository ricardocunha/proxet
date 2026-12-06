# Monthly category budgets: design

This design covers the user story in `TASK.md`. It builds on `docs/architecture/current-state.md`, which this document calls "the review" and cites by section number. No feature code exists yet.

The hiring team asked for the backend logic to be in Python, as a small service next to the app, if feasible. The Python decision is recorded in `docs/adr/0001-python-budget-engine.md`.

## Summary

- The TypeScript server keeps everything that touches the database, the session, plans, email, and compliance.
- A stateless Python service, the budget engine, owns the budget rules. It gets one month of category ids, signed amounts, and dates. It returns spent, remaining, over-or-within, and whether an email is due. It stores nothing.
- Two new tables live in the existing database. `budgets` holds the limits. `budget_notifications` is the ledger that allows one email per budget per month.
- Transaction writes never call the engine in the request path. A check runs after the write commits and is not awaited. An hourly sweep catches checks that failed.
- If the engine is down, budget CRUD still works, the page shows limits without spending figures, and emails are delayed until the engine is back.

## 1. Where Python can go

The database is PGlite inside the Node process in dev and test (review section 1). Another process cannot connect to it. In production the app may use `DATABASE_URL` Postgres instead, but dev, test, and E2E always use PGlite.

| | A. Stateless engine called by TS | B. Python owns its own store | C. All TypeScript | D. Python reads the app database |
| --- | --- | --- | --- | --- |
| Where user data lives | One store. Python sees one month of amounts in transit only. | Two stores. Budgets and the ledger in Python, everything else in Postgres. Python also needs transaction data, so either a copy (a third place) or a call back to TS for every evaluation. | One store. | One store. |
| Compliance work | The nine places in section 9, all in TS. | The same nine places, plus export, hard delete, and category deletion must call Python. Account deletion is no longer one database transaction. | The nine places. | The nine places, plus a second database user with read grants. |
| Failure behavior | Engine down: figures and emails pause. CRUD and transaction writes work. | Python down: budget CRUD fails, and hard delete cannot finish, so the compliance sweep stalls. | No new failure mode. | Python down: figures pause, as in A. |
| Testability | Pure function plus shared contract cases. TS tests use a fake engine. E2E starts the Python process. | Two databases to seed and wipe. The contract grows to CRUD, auth, and plan checks. | One test runner, existing patterns. | Not testable in dev or test, because PGlite has no network port. |
| Fit with the existing code | TS keeps `requireUserId`, ownership checks, `getEntitlements`, `sendEmail`, and the compliance functions unchanged in shape. One new HTTP hop. | Duplicates auth, ownership, and entitlements in Python. The payload needs a user id. | Best fit. Uses only existing patterns. | Dev and production diverge, since only production has a reachable database. |
| Meets the Python constraint | Yes | Yes | No | Only in production |

**Recommendation: option A.** It meets the constraint without moving user data out of the one store that export and deletion already cover. The Python part is small, which the ADR states plainly. Option C is the fallback if the hiring team drops the constraint, and the shared contract cases (section 10) make a later port to TypeScript checkable.

## 2. The split

| Concern | Owner | Module |
| --- | --- | --- |
| Budget rules: month window, what counts as spending, subtree rollup, over-or-within, email due | Python | `services/budget-engine/budget_engine/engine.py` (pure, no I/O) |
| Request validation and HTTP | Python | `services/budget-engine/budget_engine/app.py`, `models.py` |
| Session, ownership, input validation | TS | new `src/server/budgets.functions.ts` |
| Queries, ledger claims, email sending, engine calls | TS | new `src/server/budgets.server.ts` |
| HTTP client with timeout and response parsing | TS | new `src/server/budget-engine.server.ts` |
| Plan limit | TS | `src/server/billing.server.ts` |
| Page and navigation | TS | new `src/routes/_authed/budgets.tsx`, `src/components/sidebar.tsx` |
| Export, deletion, privacy text | TS | the places in section 9 |

Python stack: Python 3.12 (installed through mise), FastAPI with Pydantic v2, uvicorn, pytest, Hypothesis, and ruff. `uv` manages the dependencies and lockfile in `services/budget-engine/`.

## 3. HTTP contract

`POST /v1/evaluate` evaluates every budget of one user for one month. `GET /health` returns `{"status": "ok"}`.

Rules for the payload:

- Money is integer minor units, the same as `transactions.amount_minor`. Amounts are signed. Negative is an expense.
- The payload has no user id, username, email, account, description, or category name. Ids are the random UUIDs the app already uses for budgets and categories.
- `month` is `YYYY-MM`. Dates are `YYYY-MM-DD`.

Request:

```json
{
  "contract_version": 1,
  "month": "2026-12",
  "categories": [
    { "id": "6f1c0e2a-0001", "parent_id": null },
    { "id": "6f1c0e2a-0002", "parent_id": "6f1c0e2a-0001" },
    { "id": "6f1c0e2a-0003", "parent_id": "6f1c0e2a-0002" }
  ],
  "budgets": [
    { "id": "b7d2-0001", "category_id": "6f1c0e2a-0001", "limit_minor": 50000 },
    { "id": "b7d2-0002", "category_id": "6f1c0e2a-0002", "limit_minor": 30000 }
  ],
  "transactions": [
    { "category_id": "6f1c0e2a-0003", "amount_minor": -32000, "date": "2026-12-03" },
    { "category_id": "6f1c0e2a-0001", "amount_minor": -21000, "date": "2026-12-10" },
    { "category_id": "6f1c0e2a-0001", "amount_minor": 5000, "date": "2026-12-11" },
    { "category_id": "6f1c0e2a-0002", "amount_minor": -1000, "date": "2026-11-30" }
  ],
  "notified_budget_ids": ["b7d2-0002"]
}
```

Response, status 200:

```json
{
  "contract_version": 1,
  "month": "2026-12",
  "results": [
    {
      "budget_id": "b7d2-0001",
      "limit_minor": 50000,
      "spent_minor": 53000,
      "remaining_minor": -3000,
      "status": "over",
      "notify": true
    },
    {
      "budget_id": "b7d2-0002",
      "limit_minor": 30000,
      "spent_minor": 32000,
      "remaining_minor": -2000,
      "status": "over",
      "notify": false
    }
  ]
}
```

In the example, the grandchild expense of 32000 counts toward both budgets. The refund of 5000 is ignored. The November row is outside the month and is ignored. Budget `b7d2-0002` is over but was already notified this month, so `notify` is false.

Field rules:

- `spent_minor` is the sum of `-amount_minor` over rows with `amount_minor < 0`, a date inside `month`, and a category in the budget's subtree (the budget's category and all its descendants, at any depth).
- `remaining_minor` is `limit_minor - spent_minor`. It is negative when over.
- `status` is `"over"` when `spent_minor > limit_minor`, otherwise `"within"`.
- `notify` is true when `status` is `"over"` and the budget id is not in `notified_budget_ids`.
- `results` has one entry per budget, in request order.

Errors, status 422, with body `{"error": {"code": "invalid_request", "detail": "<text>"}}`:

- `contract_version` is not 1.
- `month` or a `date` does not match its format.
- A budget or category id repeats.
- `limit_minor` is not a positive integer, or an amount is not an integer.
- A budget names a category that is not in `categories`.

Rows whose `category_id` is not in `categories` are ignored, not rejected. A `parent_id` chain that loops is cut at the first repeated id, so a malformed tree cannot hang the engine.

The TS client sends with `AbortSignal.timeout(2000)`, the pattern in `src/server/ai.ts:125`. It parses the response with a Zod schema. A timeout, a network error, a non-200 status, or a response that fails the schema all count as "engine unavailable".

## 4. Tables and migration

One generated migration, `drizzle/0004_*.sql`, from `pnpm run db:generate`. It follows the existing style: text UUID keys, `timestamptz` columns, and foreign keys with the default `ON DELETE no action`. Deletes are explicit, as in `hardDeleteUser`.

`budgets`:

| Column | Type | Rule |
| --- | --- | --- |
| `id` | text | primary key |
| `user_id` | text | not null, references `users.id` |
| `category_id` | text | not null, references `categories.id` |
| `limit_minor` | integer | not null, check `limit_minor > 0` |
| `created_at` | timestamptz | not null, default now |
| `updated_at` | timestamptz | not null, default now |

Constraints: unique index on `(user_id, category_id)`, so a category has at most one budget.

`budget_notifications`, the ledger:

| Column | Type | Rule |
| --- | --- | --- |
| `id` | text | primary key |
| `user_id` | text | not null, references `users.id` |
| `budget_id` | text | not null, references `budgets.id` |
| `month` | text | not null, `YYYY-MM` |
| `outcome` | enum `budget_notification_outcome` | `sent`, `suppressed`, or `no_recipient` |
| `created_at` | timestamptz | not null, default now |

Constraints: unique index on `(budget_id, month)`. That index is the "one email per budget per month" rule. `user_id` is stored directly, as `receipts` does, so tenant filters and `hardDeleteUser` do not need a join.

Code changes: `src/db/schema.ts` gets both tables and the enum. Both tables join `OWNED_TABLES` (section 9).

## 5. Acceptance criteria

| Criterion | How it is met | Module |
| --- | --- | --- |
| New "Budgets" page in the main navigation | A `/budgets` entry after Categories in `navItems`, with `m.nav_budgets()`. The page lists budgets, a form to add one, and the plan usage line. | `src/components/sidebar.tsx`, `src/routes/_authed/budgets.tsx`, `messages/en.json` |
| Add, change the limit, remove | `createBudget`, `updateBudgetLimit`, `deleteBudget` server functions with Zod input validators. The category is checked with `ownedEntityExists("category", ...)`. Each update and delete filters by `id` and `user_id`. The limit is entered as text and parsed with `parseAmountToMinor`. | `src/server/budgets.functions.ts`, `src/lib/money.ts` |
| Show limit, spent, left, and over | `getBudgetsOverview` loads the data, calls the engine, and joins category names and colors. Over budgets show a red badge with "Over by" and the amount. | `budgets.server.ts`, `engine.py`, `budgets.tsx` |
| A parent budget includes its subcategories | The engine rolls up the full subtree at any depth. It does not use the one-level `getTopCategory` from analytics. | `engine.py` |
| Only spending counts | The engine ignores rows with `amount_minor >= 0`. A refund never lowers `spent_minor`. | `engine.py` |
| Budgets reset every month | Every evaluation is for one `month`. Spending outside it is ignored, so a new month starts at zero with no job. The ledger is keyed by month, so a new month allows a new email. | `engine.py`, `budget_notifications` |
| Email when over, at most one per budget per month | `checkBudgetAlerts(userId)` runs after spending writes and in the hourly sweep. It claims the ledger row with `INSERT ... ON CONFLICT DO NOTHING` before sending. | `budgets.server.ts`, `src/server/email.ts`, `maintenance.server.ts` |
| Free plan: 3 budgets. Pro: unlimited | `Entitlements` gets `maxBudgets` (3 on free from `env.billing.freeMaxBudgets`, `null` on pro). `checkBudgetLimit` mirrors `checkAccountLimit` and returns the code `budget_limit_reached`. | `billing.server.ts`, `env.ts`, `billing.functions.ts`, `billing.tsx` |

### Email flow

```mermaid
sequenceDiagram
    participant UI as Browser
    participant Fn as transactions.functions.ts
    participant B as budgets.server.ts
    participant E as Budget engine (Python)
    participant DB as Database
    participant M as sendEmail

    UI->>Fn: createTransaction
    Fn->>DB: insert transaction
    Fn-->>UI: success (write is done)
    Fn-)B: void checkBudgetAlerts(userId)
    B->>DB: budgets, categories, month rows, ledger ids
    B->>E: POST /v1/evaluate
    E-->>B: results with notify flags
    loop each result with notify = true
        B->>DB: insert ledger row ON CONFLICT DO NOTHING
        alt row inserted and email verified
            B->>M: over-budget email
        end
    end
```

`checkBudgetAlerts(userId)` in detail:

1. Return early if the user has no budgets. No engine call happens for most writes of most users.
2. Load budgets, categories, the month's categorized transactions, and the ledger budget ids for the month.
3. Call the engine. On "engine unavailable", log a warning with the user id only and return.
4. For each result with `notify` true, insert the ledger row. Only the caller whose insert returns a row continues, so parallel writes send one email.
5. Look up `users.email` and `email_verified_at`. With a verified email, send and keep `outcome = sent`. If `sendEmail` throws, delete the ledger row, so the next sweep retries. Without a verified email, set `outcome = no_recipient`.

The function takes an optional `deps = { db, engine }` argument, the same injection style as the `db` parameter in `billing.server.ts`, so unit tests can pass a fake engine.

## 6. When the engine is down or slow

- **Transaction writes.** They never wait for the engine. Each trigger is `void checkBudgetAlerts(userId).catch(log)` after the write, the pattern `requestAccountDeletion` uses for email. A slow engine delays only the background check, which gives up after 2 seconds.
- **Budget CRUD.** It does not need the engine. Create, edit, and delete keep working.
- **The page.** `getBudgetsOverview` returns `engineAvailable: false`. The page shows each budget's category and limit, a dash for spent and left, and a banner from `m.budgets_engine_unavailable()`.
- **Emails.** A missed check is retried by the hourly sweep. Section 7 explains the delay this allows.
- **Readiness.** `/health/ready` does not check the engine. If it did, an engine outage would take the whole app out of the load balancer, which is worse than paused figures.
- **Configuration.** `BUDGET_ENGINE_URL` in `env.ts` defaults to `http://127.0.0.1:8001`. It is optional, because the feature degrades instead of failing.

## 7. Open questions and decisions

Decisions you confirmed on 2026-12-04 are marked *(confirmed)*. The rest are my recommendations.

| Question | Decision |
| --- | --- |
| What "this month" means | The calendar month of `transactions.date`. The current month is the server's UTC month, from `monthStart()` in `ai-usage.server.ts`. The page, the alert check, and the sweep all use it. *(confirmed)* |
| What counts as spending | Transactions with `amount_minor < 0` and a category. Uncategorized rows never count. Receipt item categories are ignored. Only the transaction's category counts, as in `getDashboardSummaryInternal`. Transfers count if the user budgets the Transfers category. |
| What the engine receives | Per-transaction rows of category id, signed amount, and date, so all rules live in Python. *(confirmed)* |
| Parent and child budgets together | Each is evaluated on its own. A child's spending counts toward the child and every budgeted ancestor. Nothing checks that child limits fit inside the parent, and each budget can send its own email. |
| When a budget is over | When `spent_minor > limit_minor`. At exactly the limit it is within, with nothing left. |
| Which writes trigger the check | Writes that can raise a budget's spending: `createTransaction`, `updateTransaction`, `confirmImport`, `saveReceiptAndLink`, `applyRuleToExisting`, `reCategorizeTransactions`, `deleteCategory` with a reassignment target, and `updateCategory` (moving a category changes rollups). Deletes cannot raise spending, so `deleteTransaction`, `deleteImportBatch`, and `deleteReceipt` do not trigger. |
| Budget created or limit lowered while already over | No email. The create or update function asks the engine for that budget and, when it is over, inserts the ledger row with `outcome = suppressed`. *(confirmed)* |
| Who receives the email | The account's email, only when `users.email` is set and `email_verified_at` is not null. *(confirmed)* |
| What the email contains | Subject and body from new `m.email_budget_over_*` messages. The body has the category name, the month, the limit, the amount spent, and the amount over, formatted with `formatMinor` and `m.analytics_currency()`, plus a link to `${env.email.baseUrl}/budgets`. It has no transaction descriptions. |
| Free limit after a downgrade | Existing budgets stay. They keep being evaluated and can still send emails. Creating a new budget is blocked while the count is at or above 3. This matches the account rule in `checkAccountLimit`. |
| Free limit races | `createBudget` counts and inserts inside one `db.transaction`, after locking the user's row with `SELECT ... FOR UPDATE`. Two parallel creates cannot both pass the limit. |
| Currency | No conversion. Amounts from all accounts are summed and labeled with `m.analytics_currency()`, as the dashboard does. A limit has no currency of its own. |
| Category deletion | `deleteCategory` deletes the ledger rows and budgets of every category in `allIdsToDelete`, filtered by `user_id`, before it deletes the categories. With a reassignment target, budgets are not moved to the target, because the target may have its own budget. The reassignment then triggers the alert check. The whole delete runs in one transaction under the same user-row lock as `createBudget`, so a delete and a create for the same user run one after the other: a create that loses the race returns `not_found`, and a delete that fails leaves nothing changed. The lock is held for the whole delete, so that user's budget creates and deletes wait. Other users are not affected. A reassignment target inside the deleted subtree is refused with "Cannot reassign transactions to a subcategory of the category being deleted". |
| Category moved under a new parent | No data change. The next evaluation reads the new tree. |
| Delete and recreate a budget in the same month | The new budget has a new id and can send its own email. |
| Which months the page shows | The current month only. History is out of scope. |
| Maximum limit | `limit_minor` up to 2,000,000,000 (20 million in major units), inside the 32-bit `integer` range. |

## 8. Python service operations

- **Process.** `uvicorn budget_engine.app:app --host 127.0.0.1 --port 8001`. It binds to loopback in dev and test. In production it runs as a second container on a private network next to the app container. The image's command binds `0.0.0.0` so the app can reach it, so the network is the only protection: the engine is never published on a host port (`docs/runbooks/deploy.md`).
- **No authentication in v1.** The service is stateless and the payload has no identifiers. It must never be exposed publicly. Section 12 lists this as a limitation.
- **Logging.** The access log has method, path, status, and duration only. The app never logs request or response bodies. Errors log the exception type and the counts of budgets and rows.
- **Docker.** `services/budget-engine/Dockerfile` on `python:3.12-slim`, with runtime dependencies from `uv sync --locked --no-dev`, running as a non-root user. The CI `docker` job builds and pushes it as `ghcr.io/<repo>/budget-engine`, tagged with the commit SHA and `latest` like the app.
- **Local dev.** A new `pnpm run engine` script starts the service with `uv run`.

## 9. Compliance

Budgets and ledger rows are user data, so they go in every place the review lists in section 7.

1. **Schema and migration.** Both tables and the enum in `src/db/schema.ts`, and the generated `drizzle/0004_*.sql` with its journal entry.
2. **`collectUserExport()`.** Select `budgets` and `budget_notifications` by `user_id`.
3. **`buildExportZip()`.** Add `budgets` and `budgetNotifications` keys to `export.json`. Add `budgets.csv` with id, category name, limit, created_at, and updated_at.
4. **`hardDeleteUser()`.** Delete `budget_notifications`, then `budgets`, both before the `categories` delete. Otherwise the transaction fails on the foreign key and rolls back (review section 13, risk 2).
5. **`OWNED_TABLES`.** Add `budget: schema.budgets` and `budgetNotification: schema.budget_notifications`. Add a seeded row for each in `tests/authorization.test.ts`.
6. **`tests/compliance.test.ts`.** Seed budgets and a ledger row in `seedFullUser`. Clean them in `wipeUser`. Assert them in the export test and in the hard-delete `remaining` list.
7. **`messages/en.json`.** Add budgets and budget alert records to `privacy_what_body`, and budgets to `settings_export_desc`.
8. **`deleteCategory`.** Delete the ledger rows and budgets of the deleted categories (section 7).
9. **`tests/e2e/compliance.spec.ts`.** Assert that a user's budget appears in `export.json`.

Beyond the review's list:

- **Logger redaction.** Add `limit_minor`, `spent_minor`, and `remaining_minor` to the `redact.paths` in `src/server/logger.ts`, at the top level and one level deep, as the existing keys are.
- **The Python service.** It stores nothing, so export and deletion do not involve it. It is operated by the app owner, so it is not a subprocessor and the privacy page's subprocessor list does not change.
- **Retention.** Budget and ledger rows live as long as the account. They go with the budget or with the account. No extra sweep is needed.

## 10. Test plan

Every layer must keep the baseline in `docs/testing/baseline.md`: 199 Vitest tests passing and 149 of 150 Playwright tests passing, with only the known time-zone failure.

### Python unit tests (pytest)

In `services/budget-engine/tests/test_engine.py`, against the pure `evaluate()`:

- Rollup through three levels of categories.
- Refund rows and zero-amount rows ignored.
- Uncategorized rows and rows with an unknown category ignored.
- Rows dated outside the month ignored, including the first and last day of the month as boundaries.
- Exactly at the limit is within. One minor unit above is over.
- `notify` only when over and not already notified.
- Parent and child budgets both over in one request.
- No budgets and no rows.
- A looping `parent_id` chain terminates.

In `test_app.py`, through FastAPI's test client: each 422 rule in section 3, and the health endpoint.

### Python property tests (Hypothesis)

In `test_properties.py`, over generated category trees, budgets, and rows:

- `spent_minor` is never negative.
- Adding any row with a non-negative amount never changes any result.
- A parent budget's `spent_minor` is at least that of any budget on a descendant category.
- `spent_minor` equals a brute-force sum computed by a separate, simple reference function.
- `remaining_minor` equals `limit_minor - spent_minor`.
- `notify` implies `status == "over"` and the id is not in `notified_budget_ids`.
- Shuffling the order of categories or rows changes no result.

### Shared contract cases

`contracts/budget-engine/v1/cases/*.json`. Each file holds a `name`, a `request`, and the expected `response`. The cases cover the section 3 example, every rule in section 7 that the engine decides, and one invalid request with its 422 body.

- Python `test_contract.py` runs every case through `evaluate()` and through the HTTP app, and compares the full response.
- TS `tests/budget-engine-contract.test.ts` parses every case with the TS request and response Zod schemas. It also builds an engine request from rows seeded to match one case, and compares it to that case's `request`. A field rename on either side fails a test.

### TypeScript server tests (Vitest, in-memory PGlite)

In `tests/budgets.test.ts`, calling `budgets.server.ts` with a fake engine:

- Create, update, and delete are scoped to the owner, and another user's budget id behaves as not found.
- One budget per category. A second one returns an error.
- Free plan blocks the fourth budget with `budget_limit_reached`. Pro allows more. After a downgrade, existing budgets remain and creation is blocked.
- The serialized engine request contains no user id, username, email, or description.
- `checkBudgetAlerts` sends one email and writes one ledger row, including when two calls run in parallel. The email is read with `getCapturedEmails(to)`.
- An unverified user gets no email and an `outcome = no_recipient` row.
- An engine that throws, times out, or returns an invalid body causes no exception and no ledger row.
- A failed `sendEmail` leaves no ledger row.
- Creating a budget that is already over writes an `outcome = suppressed` row and sends nothing.
- `deleteCategory` removes the budgets and ledger rows of the category and its descendants.

Changes to existing tests: `tests/billing.test.ts:59` gets `maxBudgets` in both expected objects. `tests/compliance.test.ts` and `tests/authorization.test.ts` change as section 9 says.

### Playwright E2E

`tests/e2e/budgets.spec.ts`, using the `signedInUser` fixture. `playwright.config.ts` changes `webServer` to an array that also starts the engine on `127.0.0.1:8001`.

- The sidebar link opens the Budgets page.
- Add a budget, change its limit, and remove it.
- Spending entered through the transactions form shows as spent and left. Passing the limit shows the over badge.
- An expense on a subcategory counts toward the parent's budget.
- An income transaction in the category leaves spent unchanged.
- A transaction dated in the previous month does not count.
- The fourth budget on free shows the upgrade message. After `POST /test-set-plan?plan=pro`, it succeeds.
- Two expenses that each push the budget further over produce one email, checked with `GET /test-emails?to=`. Alert checks are not awaited, so the test polls the endpoint with `expect.poll`.
- Deleting the budgeted category removes the budget from the page.

A new `POST /test-run-budget-sweep` route, gated on `TEST_MODE` like the other `test-*` routes, runs one sweep pass, because the hourly loop is off in test mode.

### Build and CI

- `package.json` gets `test:py` (`uv run --project services/budget-engine pytest` and `ruff check`). `check` runs it after `test`.
- `.github/workflows/ci.yml` installs `uv` in the `check` job.
- The engine-down path is covered by the TS server tests, not by E2E, because stopping the engine mid-run would affect parallel tests.

## 11. Delivery order

Each step ends with `pnpm run check` compared against the baseline.

1. Schema, migration, and the compliance places in section 9, with their tests.
2. Python engine with unit, property, and contract tests.
3. TS engine client and `budgets.server.ts` with the fake-engine tests.
4. Entitlements and the plan limit.
5. Page, navigation, and messages, with the E2E spec.
6. Alert checks on the write paths, the sweep, and the email E2E tests.
7. CI and Docker changes.

## 12. Known limitations

- **Delayed emails.** If the engine is down, an email waits for the next sweep, up to one hour after the engine returns.
- **A lost email is possible.** A crash between the ledger insert and the send leaves a claimed month with no email. The design prefers at most one email over at least one.
- **Missed suppression.** If the engine is down when a budget is created already over, no `suppressed` row is written, and the next check sends an email.
- **The UTC month.** A user west of UTC sees the new month early on the last evening of a month. The dashboard's "This month" uses local time, so the two pages can disagree for a few hours.
- **Currencies are mixed.** Accounts in different currencies are summed into one figure with a fixed "PLN" label.
- **Receipt item splits are ignored.** A receipt with items in other categories counts entirely toward the transaction's category.
- **Current month only.** No history or past-month view.
- **No service authentication.** The engine relies on network isolation.
- **Payload size grows with activity.** The request carries every categorized transaction of the month. A user with thousands of rows a month sends a few hundred kilobytes per check.
- **A second runtime.** Dev, CI, and Docker now need Python and `uv` as well as Node and `pnpm`.
- **An existing bug is not fixed here.** `deleteCategory` filters its last three statements by category id only (review section 13, risk 1). The new budget deletes in that function filter by `user_id`, but the existing statements are unchanged. Fixing them belongs in a separate change.
