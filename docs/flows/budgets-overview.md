# Flow: budgets overview and budget CRUD

How the Node app turns stored budgets into the figures a user sees. The calculation itself is in `docs/flows/evaluate-budgets.md`. The page that shows it is `src/routes/_authed/budgets.tsx` (see "The Budgets page" below).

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

## The Budgets page

```mermaid
flowchart LR
    S["sidebar.tsx: Budgets link"] --> P["_authed/budgets.tsx"]
    P -->|"useQuery budgets"| O["getBudgetsOverview"]
    P -->|"useQuery billing"| B["billing.functions"]
    P -->|"useQuery categories"| C["categories.functions"]
    P --> T["budgets-table.tsx"]
    T -->|"onSaveLimit"| U["updateBudgetLimit"]
    T -->|"onRemove"| D["deleteBudget"]
    P -->|"add form"| N["createBudget"]
```

- **Route and navigation.** `src/components/sidebar.tsx` links `/budgets` directly after `/categories`. The page shows the heading, the current UTC month (`overview.month`) and a plan usage line (`maxBudgets`, `budgetsUsed`).
- **Queries.** Module-level keys `["budgets"]`, `["billing"]` (the key `billing.tsx` also uses) and `["categories"]`. Create, update and delete invalidate `["budgets"]` and `["billing"]` on success, so a budget change also refreshes the billing page cache.
- **Add form.** Before sending, the form checks both fields with `parseLimit` and a category check, and shows the category and limit errors together (separate `role="alert"` paragraphs tied to their fields by `aria-describedby` and `aria-invalid`). Errors that are not about a field (`budget_exists`, `not_found`, `budget_limit_reached`, generic) show in the form-level alert. The server still validates everything. A Category select with "Parent / Child" options (categories that already have a budget are left out) and a "Monthly limit" text input. At the free limit the form is replaced by the limit text and an "Upgrade to Pro" link to `/billing`. A `budget_limit_reached` result from a race shows in the form; the billing refetch that follows then swaps the form for the limit section.
- **Errors.** Result codes `invalid_limit`, `not_found`, `budget_exists`, `budget_limit_reached` map to `m.*` messages. The server's English text is never shown.
- **Table.** `src/components/budgets-table.tsx` is presentational: it takes a `BudgetsOverview` and the `onSaveLimit` and `onRemove` callbacks (each resolves to a translated error or null). Columns: Category, Limit, Spent, Left and Actions, with the same header classes as `/categories` (small, uppercase, tracked, muted, `bg-muted/40`). Row actions are labelled "Edit" and "Remove" buttons; their accessible names stay "Edit limit for {category}" and "Remove budget for {category}". They are styled like `EditButton` and `DeleteButton` (`src/components/ui/action-buttons.tsx`) but not reused: those take no `aria-label`, and `DeleteButton` reads "Delete" where this page says "Remove". An over budget shows an "Over budget" badge and "Over by {amount}", so the state does not depend on colour. Edit is inline ("Edit limit for {category}"); remove opens an alertdialog.
- **Phone layout.** Below `md` the same `<table>` stacks with CSS only: each budget is a card with the category and badge on top, one label/value line per figure (the label comes from the cell's `data-label` through `::before`, the value is right-aligned), then Edit and Remove. The `<thead>` is `max-md:sr-only`, so screen readers keep the column headers. The edit row stacks the same way. `tests/e2e/budgets.spec.ts` checks at 390x844 that nothing overflows or is clipped.
- **Engine down.** With `engineAvailable: false` the table shows a `role="status"` banner, "—" in Spent and Left and no over state. Add, edit and remove stay available.
- **Server boundary.** The route imports only `*.functions` modules. `budgets.functions.ts` re-exports the types `BudgetsOverview` and `BudgetOverviewItem` so the component does not import a `*.server` module.

### Test-only routes

- `GET /test-demo-budgets` (`src/routes/test-demo-budgets.ts`) is for demos and E2E. Unless `TEST_MODE === "1"` it returns 404 first. Otherwise it creates a verified user with the default categories and a "Main" account, budgets Groceries 500, Transport 400 and Entertainment 200, inserts the demo transactions (Transport 900 falls on the 15th of the previous UTC month), runs `checkBudgetAlerts`, signs the browser in and redirects to `/budgets`. The result: Groceries over budget (one email in `/test-emails?to=<user>@example.com`), Transport and Entertainment within.
- `POST /test-backdate` (`src/routes/test-backdate.ts`) accepts `budgetAlertMonths=<n>`, which moves `budget_notifications.month` of the user's rows back n calendar months. At least one of its three params is required.

## E2E setup

`playwright.config.ts` starts two servers: the app, with `BUDGET_ENGINE_URL=http://127.0.0.1:8001`, and the engine (`pnpm run engine`, health check `/health`, never reused). Spent and Left in E2E therefore come from the live engine. `tests/e2e/budgets.spec.ts` pins the browser time zone to UTC so typed dates fall in the server's UTC month. The engine-down state is covered by `tests/unit/budgets-table.test.tsx`, not by an E2E test.

### Trade-offs

- **Table as its own component.** Vitest can render the engine-down state. Rejected: an E2E test that stops the shared engine, which would break parallel tests.
- **One table, restyled below `md`, not a second card list.** A separate list would put every button's accessible name in the DOM twice, so Testing Library (jsdom, no CSS) and Playwright text queries would see both copies.
- **Stacked cards, not a horizontal scroll container.** Scrolling hides Left and the actions with no cue.
- **Demo route is `GET`.** It opens in a browser; the other `test-*` routes are `POST`.

## CRUD

- Limits go through `parseLimit` (`parseAmountToMinor`, range 1 to `MAX_LIMIT_MINOR` = 2,000,000,000 minor units). Both live in `src/lib/budget-limit.ts`, which `budgets.server.ts` re-exports and the Budgets page also calls before sending. Error codes: `invalid_limit`, `not_found`, `budget_exists`, `budget_limit_reached` (with `limit`).
- Create: one transaction. Lock the user row (`FOR UPDATE`), `ownedEntityExists("category", ..., tx)`, `checkBudgetLimit`, insert with `ON CONFLICT DO NOTHING` on `(user_id, category_id)`; an empty insert result is `budget_exists`.
- Update and delete filter by `id` and `user_id` in one statement. A budget of another user gives the same `not_found` as a missing id.
- Delete does not call the engine. Create and update call `suppressIfOver` after the write, which can record a `suppressed` ledger row (`docs/flows/budget-alerts.md`); it never fails the write.
- Deleting a category deletes the budgets on it and on its subcategories (`categories.server.ts:deleteCategoryForUser`).

## Trade-offs

- **Row lock, not serializable isolation or the unique index.** Serializable needs retry handling. The unique index limits one budget per category but does not limit the count. Cost: create takes a lock on the user row. Revisit if budget creation becomes frequent per user.
- **`ON CONFLICT DO NOTHING`, not catching error 23505.** Inside a transaction a caught unique violation aborts it, and drizzle wraps the driver error.
- **Any mismatch means unavailable, not a partial answer.** The contract returns results in request order, so drift is treated as a fault.
- **Short timeout.** A hung engine delays the overview by at most the timeout (2000 ms default); the page degrades instead of failing. Latency of a normal call is not measured yet.
