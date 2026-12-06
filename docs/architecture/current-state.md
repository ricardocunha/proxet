# Current-state architecture

This document describes the starter code at commit `c272a40`, before any change. Every statement comes from the code. A statement marked *(inferred)* is a conclusion that I did not run or that the code does not state directly.

```mermaid
flowchart TD
    Browser["Browser: React 19, TanStack Router and Query"]
    subgraph Server["Node server: Nitro output, TanStack Start"]
        MW["Request middleware in src/start.ts"]
        Routes["src/routes: pages, server routes, test-* routes"]
        Fn["src/server/*.functions.ts: createServerFn handlers"]
        Srv["src/server/*.server.ts: queries and business logic"]
        Session["src/server/session.ts: cookie session"]
        Loop["maintenance.server.ts: hourly compliance sweep"]
    end
    DB[("Postgres dialect via Drizzle: PGlite or node-postgres")]
    Store["Receipt storage: local disk or S3"]
    Mail["Email: console, test capture, or Resend"]
    Stripe["Stripe API and webhook"]
    AI["AI backend: OpenRouter, llama.cpp, or fake"]

    Browser -->|"page load and server-function RPC"| MW
    MW --> Routes
    Routes --> Fn
    Fn --> Session
    Fn --> Srv
    Srv --> DB
    Fn --> DB
    Srv --> Store
    Srv --> Mail
    Fn --> AI
    Stripe -->|"POST /api/stripe-webhook"| Routes
    Fn --> Stripe
    MW -->|"first request arms"| Loop
    Loop --> Srv
```

## 1. Stack and runtime

- **Framework.** TanStack Start on Vite 8 with the Nitro plugin (`vite.config.ts`). React 19 with the React Compiler Babel preset. Tailwind 4. Paraglide generates `src/paraglide/` from `messages/en.json`.
- **Package manager.** `pnpm@10.33.0` (`package.json` `packageManager`). The `#/*` import alias maps to `./src/*`.
- **ORM.** Drizzle with the `postgresql` dialect (`drizzle.config.ts`). SQL migrations are in `drizzle/`. Four migrations exist, `0000` through `0003`.
- **Driver selection.** `createDb()` in `src/db/index.ts` picks one of three shapes:

| Condition | Driver | Data location |
| --- | --- | --- |
| `TEST_MODE=1` (wins over `DATABASE_URL`) | PGlite | `memory://` |
| `DATABASE_URL` starts with `postgres` | `pg.Pool`, `max: 10` | external Postgres |
| otherwise | PGlite | `./data/pg` |

- **Migrations run at startup.** `runMigrations()` in `src/db/migrate.ts` applies pending migrations, then `assertSchemaUpToDate()` throws if the database has fewer applied migrations than `drizzle/meta/_journal.json` lists. `db` is a top-level `await` export, so the first import of `#/db` blocks on migration.
- **Environment.** `validateEnv()` in `src/server/env.ts` parses `process.env` once at module load and exports `env`.

How the three modes differ:

| | Dev (`pnpm run dev`) | Test (`TEST_MODE=1`) | Production (`NODE_ENV=production`) |
| --- | --- | --- | --- |
| Database | PGlite at `./data/pg` | in-memory PGlite | `DATABASE_URL`, or PGlite if unset |
| `SESSION_SECRET` | falls back to `DEV_SESSION_SECRET` | same fallback | required, 32+ characters, not the dev value |
| Email provider | `console` | `test` | `resend` required, plus `EMAIL_FROM` and `APP_BASE_URL` |
| Compliance sweep loop | armed | never armed | armed |
| `test-*` routes | 404 | enabled | 404 |
| HSTS header | off | depends on `NODE_ENV` | on |

E2E runs the production build with `TEST_MODE=1`, so `NODE_ENV=production` and test mode are both active there (`playwright.config.ts`). The production checks for `EMAIL_FROM` and `APP_BASE_URL` are skipped when `isTestMode` is true (`env.ts:151`).

## 2. Request path

`createStart()` in `src/start.ts` registers four request middlewares, in this order, and one function middleware:

1. `requestContextMiddleware` calls `handleRequest()` in `src/server/observability.server.ts`. It opens an `AsyncLocalStorage` scope (`runWithRequestContext`), sets `x-request-id`, and logs method, path, status, and duration.
2. `maintenanceMiddleware` calls `ensureMaintenanceLoop()` (section 7).
3. `csrfMiddleware` returns 403 when `isForbiddenCrossSite()` in `src/lib/http-security.ts` is true for a non-GET request.
4. `securityHeadersMiddleware` adds the headers from `securityHeaders()`.
5. `errorCaptureFunctionMiddleware` (type `function`) reports errors thrown inside server-function handlers through `onServerFnError()`.

`src/start.ts` is part of the client bundle. It loads server modules with dynamic `import()` inside `.server()` callbacks for that reason.

**The file split.**

- `src/server/*.functions.ts` exports `createServerFn` wrappers. Each handler calls `requireUserId()` first. Most use `.inputValidator(zodSchema)`.
- `src/server/*.server.ts` holds server-only logic. Functions take `userId` as a parameter. Several take an optional `db` parameter for tests (`billing.server.ts`, `ai-usage.server.ts`).
- Not every server module follows the suffix. `session.ts`, `email.ts`, `env.ts`, `logger.ts`, `ai.ts`, `storage.ts`, `seed.ts`, and `rate-limit.ts` are server-only without `.server` in the name.
- The split is not strict about where queries live. `categories.functions.ts`, `accounts.functions.ts`, and `transactions.functions.ts` run Drizzle queries directly in the handler. `analytics.functions.ts` delegates to `analytics.server.ts`.

**The route import rule.** `CLAUDE.md` says route components may import only server functions, never `#/db`, `#/server/session`, or other server-only modules. What the code shows:

- Page routes follow it. `src/routes/__root.tsx` gets the user through `getSession` and `hasUsers` from `auth.functions.ts`. `src/routes/_authed.tsx` redirects to `/login` or `/setup` when `context.user` is null.
- Server routes do not follow it, and have no component. `api.export-data.ts`, `api.stripe-webhook.ts`, `health.ready.ts`, and all seven `test-*.ts` routes import `#/db` or `#/server/*` directly inside `server.handlers`.
- No lint rule enforces the rule. `.oxlintrc.json` enables only the `correctness` category. `vite.config.ts` passes `importProtection: { enabled: false }` to `tanstackStart()` only under `VITEST`, so TanStack import protection is the enforcement in dev and build *(inferred from that comment and option)*.

Route components call server functions through `useServerFn` plus `useQuery` or `useMutation`. The reference pair is `src/routes/_authed/categories.tsx` and `src/server/categories.functions.ts`. `src/routeTree.gen.ts` is generated and committed.

## 3. Data model

Source: `src/db/schema.ts`.

```mermaid
erDiagram
    users ||--o{ auth_tokens : "user_id"
    users ||--o{ sessions : "user_id"
    users ||--o{ accounts : "user_id"
    users ||--o{ categories : "user_id"
    users ||--o{ import_batches : "user_id"
    users ||--o{ transactions : "user_id"
    users ||--o{ receipts : "user_id"
    users ||--o{ categorization_rules : "user_id"
    users ||--o{ ai_usage : "user_id"
    users ||--o{ budgets : "user_id"
    users ||--o| subscriptions : "user_id is the primary key"
    accounts ||--o{ import_batches : "account_id"
    accounts ||--o{ transactions : "account_id"
    categories |o--o{ categories : "parent_id, no foreign key"
    categories |o--o{ transactions : "category_id, nullable"
    categories |o--o{ receipt_items : "category_id, nullable"
    categories ||--o{ categorization_rules : "category_id"
    categories ||--o{ budgets : "category_id"
    import_batches |o--o{ transactions : "import_batch_id, nullable"
    transactions |o--o{ receipts : "transaction_id, nullable"
    receipts ||--o{ receipt_items : "receipt_id"

    users {
        text id PK
        text username UK
        text email UK "nullable, lowercased"
        timestamptz email_verified_at
        text password_hash
        int session_version
        timestamptz deletion_requested_at
    }
    accounts {
        text id PK
        text user_id FK
        text name
        text currency "default PLN"
    }
    categories {
        text id PK
        text user_id FK
        text name
        text parent_id "no FK constraint"
        text color
        int sort_order
    }
    budgets {
        text id PK
        text user_id FK
        text category_id FK
        int limit_minor "CHECK > 0"
        timestamptz created_at
        timestamptz updated_at
    }
    transactions {
        text id PK
        text user_id FK
        text account_id FK
        date date "string YYYY-MM-DD"
        int amount_minor "signed"
        text category_id FK
        text source "manual, receipt, csv_import"
        text import_batch_id FK
    }
    receipts {
        text id PK
        text user_id FK
        text transaction_id FK
        text image_path "storage key"
        text ai_raw_response
    }
    receipt_items {
        text id PK
        text receipt_id FK
        int total_price_minor
        text category_id FK
    }
    categorization_rules {
        text id PK
        text user_id FK
        text category_id FK
        text pattern
        int priority
    }
    subscriptions {
        text user_id PK
        subscription_plan plan "free or pro"
        text status "raw Stripe status"
    }
    ai_usage {
        text id PK
        text user_id FK
        ai_usage_kind kind
        timestamptz created_at
    }
```

`stripe_events` (webhook idempotency ledger) and `todos` have no relations. `sessions` and `todos` are not read or written by any code in `src/`, except that `hardDeleteUser()` deletes from `sessions`. Sessions live in the cookie (section 4).

- **Ids.** Text primary keys, filled with `crypto.randomUUID()` in handlers.
- **Money.** Signed `integer` minor units (`amount_minor`, `total_price_minor`, `unit_price_minor`). Negative is an expense, positive is income. `src/lib/money.ts` owns conversion: `parseAmountToMinor()`, `formatMinor()`, `formatMoney()`, `minorToInputValue()`, `decimalToMinor()`. Its header comment says nothing outside the module may parse or format money. No row stores a currency except `accounts.currency`.
- **Dates.** `transactions.date` is a Postgres `date` in Drizzle `mode: "string"`, so code handles it as `"YYYY-MM-DD"` with no time zone. Every other time column is `timestamp with time zone` in `mode: "date"` (a JS `Date`).
- **Category tree.** An adjacency list on `categories.parent_id`. The column has no foreign key and no depth limit. `updateCategory` blocks cycles by walking the ancestor chain in memory. `createCategory` accepts any owned category as parent, so the tree can be deeper than two levels. Seed data in `src/server/seed.ts` uses two levels.
- **Foreign keys.** Every constraint in `drizzle/*.sql` is `ON DELETE no action`. No cascades exist. The comment on `hardDeleteUser()` says the same.

## 4. Auth, sessions, and tenant isolation

- **Session storage.** `useAppSession()` in `src/server/session.ts` wraps TanStack `useSession` with `env.sessionSecret`. The cookie holds `SessionData`: `userId`, `username`, `sessionVersion`. Cookie settings come from `getSessionCookieConfig()`: `httpOnly`, `sameSite: "lax"`, `secure` from `x-forwarded-proto` or the request URL, 30-day `maxAge`.
- **Resolution.** `resolveSessionUser()` loads the user row and compares `users.session_version` with the cookie value. A mismatch or a missing user clears the cookie and returns null. It calls `setContextUserId()` so log lines carry the user id.
- **Guard.** `requireUserId()` throws `new Response("Unauthorized", { status: 401 })`. Every server function that touches user data calls it.
- **Revocation.** `resetPassword` and `logoutEverywhere` in `auth.functions.ts` increment `session_version`. `rotateSession()` clears then sets the session on login and registration.
- **Rate limits.** `checkRateLimit()` and the lockout helpers in `src/server/rate-limit.ts` keep state in process memory.
- **Tenant isolation.** No row-level security exists. Each query adds `eq(table.user_id, userId)`. `src/server/ownership.server.ts` exports `OWNED_TABLES` (transaction, account, category, rule, receipt, importBatch, budget) and `ownedEntityExists(entity, userId, id, db?)` (`db` may be a transaction), which checks id and owner in one query. Only `transactions.functions.ts` calls it. Other handlers inline the same `and(eq(id), eq(user_id))` filter. `tests/authorization.test.ts` iterates `Object.keys(OWNED_TABLES)` and needs a seeded id for each entity.

## 5. Plans and entitlements

Source: `src/server/billing.server.ts`.

- `Plan` is `"free" | "pro"`. `Entitlements` is `{ plan, maxAccounts: number | null, maxBudgets: number | null, scansPerMonth }`, where `null` means unlimited.
- `entitlementsForPlan(plan)` builds the object from `env.billing.freeMaxAccounts` (default 2, `BILLING_FREE_MAX_ACCOUNTS`), `env.billing.freeMaxBudgets` (default 3, `BILLING_FREE_MAX_BUDGETS`; pro is `null`), `env.ai.freeScansPerMonth` (default 10), and `env.billing.proScansPerMonth` (default 200).
- `getEffectivePlan(userId)` returns `"pro"` only when the `subscriptions` row has `plan = "pro"` and a status in `ENTITLED_STATUSES` (`active`, `trialing`, `past_due`). No row means free.
- `getEntitlements(userId)` is the one function gated features call.

**How a limit is enforced today.** Two examples exist.

1. Account count. `createAccount` in `accounts.functions.ts` calls `checkAccountLimit(userId)`. It counts the user's `accounts` rows and returns `{ allowed: false, code: "account_limit_reached", limit, error }` when the count is at or above `maxAccounts`. The handler returns `{ error, code, limit }`. `src/routes/_authed/accounts.tsx:376` maps the code to `m.account_limit_reached({ limit })`. The check and the insert are separate statements with no lock.
2. Budget count. `createBudgetForUser` (`budgets.server.ts`) runs in one transaction that locks the user row with `SELECT ... FOR UPDATE`, then calls `checkBudgetLimit(userId, tx)`, then inserts. The lock makes parallel creates count one at a time (`tests/budgets.test.ts` runs 3 parallel creates with 2 left and expects 1 to succeed). On PGlite the transaction mutex already serializes; the lock protects node-postgres. Code `budget_limit_reached`. `createBudgetForUser` maps a foreign-key violation (Postgres `23503`, on the error or on `error.cause`, helper `isForeignKeyViolation`) to `not_found`, which happens when a category is deleted between the ownership check and the insert. Other errors are rethrown. The catch is on the transaction promise, after the rollback, because Postgres aborts the transaction on the error.
3. Scan quota. `checkScanAllowed()` in `ai-usage.server.ts` counts `ai_usage` rows since `monthStart(now)`, which is the first instant of the UTC calendar month.

The comment on `checkAccountLimit` states the downgrade policy: rows above the limit are never deleted or locked, only creation is blocked.

**Writers of `subscriptions`.** `processStripeEvent()` (called by `src/routes/api.stripe-webhook.ts` after `verifyStripeSignature()`) and `src/routes/test-set-plan.ts`. `stripe_events` makes replays no-ops. `env.billing.enabled` is true only when all three Stripe variables are set. `getBillingStatus` in `billing.functions.ts` delegates to `getBillingStatusForUser` in `billing.server.ts` and returns entitlements (with `maxBudgets`) and usage (with `budgetsUsed`) for `src/routes/_authed/billing.tsx`.

## 6. Email

Source: `src/server/email.ts`.

- `sendEmail({ to, subject, text })` switches on `env.email.provider`. `console` prints the message. `test` pushes it to the in-memory `capturedEmails` array. `resend` posts to `https://api.resend.com/emails` and throws on a non-2xx response.
- Emails are plain text. Subjects and bodies come from Paraglide messages (`m.email_*`) in `messages/en.json`, imported on the server.
- Callers either `await` the send (`sendVerificationEmail` in `auth.functions.ts`) or fire it with `void sendEmail(...).catch(log)` (`compliance.functions.ts`, `hardDeleteUser`).
- `users.email` is nullable. Callers check `if (user.email)` before sending.
- **Reading mail in tests.** `GET /test-emails?to=<address>` (`src/routes/test-emails.ts`) returns `getCapturedEmails(to)`. The buffer is shared by all parallel tests and is never cleared, so tests filter by recipient. Three E2E call sites use it.

## 7. Compliance

Source: `src/server/compliance.server.ts`, `src/server/compliance.functions.ts`, `src/lib/compliance-constants.ts`.

- **Export.** `GET /api/export-data` (`src/routes/api.export-data.ts`) calls `buildExportZip(userId)`. `collectUserExport()` selects each user-owned table by `user_id`. The zip holds `export.json` (including `budgets` and `budgetNotifications` keys; the notification ledger has no CSV), six CSV files (`transactions.csv`, `accounts.csv`, `categories.csv`, `categorization_rules.csv`, `budgets.csv`, `receipt_items.csv`), and receipt images. Each table is listed by hand in both functions.
- **Deletion.** `requestAccountDeletion` checks the password and sets `users.deletion_requested_at`. `cancelAccountDeletion` clears it. `hardDeleteUser(userId)` deletes in one transaction, children first, in this order: `receipt_items`, `receipts`, `transactions`, `import_batches`, `categorization_rules`, `ai_usage`, `subscriptions`, `accounts`, `budget_notifications`, `budgets`, `categories`, `auth_tokens`, `sessions`, `users`. Storage objects and the Stripe customer are removed after the commit.
- **Budget alert ledger.** `budget_notifications` (`src/db/schema.ts`) has one row per budget and `YYYY-MM` month (unique index `budget_notifications_budget_month_idx`) with an `outcome` of `sent`, `suppressed` or `no_recipient`. It is listed in `OWNED_TABLES` as `budgetNotification`. `deleteBudgetForUser` (in one transaction), `deleteCategoryForUser` and `hardDeleteUser` delete the ledger rows before the budgets. Flow: `docs/flows/budget-alerts.md`.
- **Retention sweep.** `runComplianceSweep()` runs `sweepExpiredDeletions()` (grace period `DELETION_GRACE_DAYS = 14`) then `purgeExpiredAiRawResponses()` (`AI_RAW_RESPONSE_RETENTION_DAYS = 90`). `ensureMaintenanceLoop()` in `src/server/maintenance.server.ts` runs it on the first request and then hourly with `setInterval`, together with `runBudgetAlertSweep()` (each with its own `.catch`). No external scheduler exists. In test mode the loop never starts, and `POST /test-run-sweep` and `POST /test-run-budget-sweep` run one pass each.
- **Privacy page.** `src/routes/privacy.tsx` renders Paraglide messages. `privacy_what_body` in `messages/en.json` lists the stored data types in prose, including monthly budgets and the record of budget alert emails. `privacy_why_body` names the over-budget email (at most one per budget per month). `privacy_sub_email` (the Resend line) lists budget alerts among the emails sent. `settings_export_desc` lists what the export contains, including budget alert records. `privacy_retention_body` takes the two constants.
- **Logging rules.** `src/server/logger.ts` redacts the keys `email`, `password`, `description`, `amount`, `amount_minor`, `limit_minor`, `spent_minor`, and `remaining_minor`, at the top level and one level deep. Its comment says the primary rule is to not pass financial content to the logger. `compliance.server.ts` logs ids and counts only.

**Where a new user-owned table must be added.** Nothing derives these lists from the schema.

1. `src/db/schema.ts`, plus a generated migration in `drizzle/` (`pnpm run db:generate`), which updates `drizzle/meta/_journal.json`.
2. `collectUserExport()`: a select and a key in the returned object.
3. `buildExportZip()`: a key in `export.json`, and a CSV file if the data is tabular.
4. `hardDeleteUser()`: a delete placed before the delete of any table it references.
5. `OWNED_TABLES` in `src/server/ownership.server.ts`, and a seeded row in `tests/authorization.test.ts`.
6. `tests/compliance.test.ts`: `seedFullUser`, `wipeUser`, the export assertions, and the `remaining` list in the hard-delete test.
7. `messages/en.json`: `privacy_what_body` and `settings_export_desc`.
8. `deleteCategory` in `categories.functions.ts`, when the table references `categories` (section 13).
9. `tests/e2e/compliance.spec.ts`, when the export assertions there should cover it.

## 8. Analytics

Source: `src/server/analytics.server.ts`, called through `analytics.functions.ts` by `src/routes/_authed/dashboard.tsx`.

- **Filter.** `buildWhereClause(userId, { from, to, accountId })` compares `transactions.date` with `gte` and `lte` on date strings.
- **Spending definition.** An expense is a row with `amount_minor < 0`. Spending is `SUM(ABS(amount_minor))` over those rows. Income is the sum of rows with `amount_minor > 0`. A positive row in an expense category counts as income and does not reduce spending.
- **`getDashboardSummaryInternal`.** Totals, plus the top five categories grouped by the transaction's own `category_id`. It uses an inner join, so uncategorized rows are left out. It does not roll subcategories up to the parent.
- **`getSpendingSankeyInternal`.** Rolls up one level in memory. `getTopCategory()` returns the direct parent, not the root, so a tree deeper than two levels is not fully rolled up. When a transaction has a receipt, `receipt_items` split the amount across subcategories.
- **`getSpendingOverTimeInternal`.** Groups by `to_char(date, 'YYYY-MM')` and by the transaction's own category.
- **Number types.** `SUM` over `integer` returns `bigint`. Each aggregate uses `.mapWith(Number)`.
- **Period.** The browser computes `from` and `to` in local time with `date-fns` in `getPeriodDates()` (`dashboard.tsx:25`). "This month" is the first day of the local month through today.
- **Currency.** Aggregates sum across all accounts and ignore `accounts.currency`. The dashboard prints `formatMinor(value)` followed by `m.analytics_currency()`, which is the fixed string `"PLN"` in `messages/en.json`. Account currency appears only as a label next to account names.

## 9. Testing

- **Unit.** Vitest, configured in `vite.config.ts`: `jsdom`, `globals: true`, files matching `tests/**/*.{test,spec}.*` except `tests/e2e/**`. `tests/setup.ts` sets `TEST_MODE=1` and deletes `DATABASE_URL`, so `#/db` is an in-memory PGlite with real migrations. Tests import `*.server.ts` modules directly and clean up their own rows by fixed user id. `tests/unit/` holds component tests.
- **E2E.** Playwright, `tests/e2e/`, 25 spec files. `webServer.command` is `pnpm run preview`, which builds and starts the production server with `TEST_MODE=1` and `AI_FAKE=1`. All tests in a run share one in-memory database. Isolation comes from one new user per test.
- **Projects.** `setup` runs `setup.spec.ts` serially first, because it tests the "no users yet" redirect. `chromium` depends on it and runs in parallel (4 workers in CI).
- **Fixtures.** `tests/e2e/fixtures.ts` exports `test` with `signedInUser` and `unauthUser`. Both call `POST /test-create-user?seed=defaults`, which seeds default categories, rules, and a "Main" account. The `page` fixture disables CSS animations and waits for `networkidle` after `goto`.
- **Test-only routes.** Each returns 404 unless `process.env.TEST_MODE === "1"`.

| Route | Purpose |
| --- | --- |
| `test-create-user` | new user, optional seed, optional session |
| `test-set-plan` | write `subscriptions` for the signed-in user (`?plan=`, `?status=`) |
| `test-emails` | read captured emails |
| `test-run-sweep` | run one compliance sweep |
| `test-backdate` | backdate `deletion_requested_at` or `receipts.created_at` |
| `test-add-rule` | insert a categorization rule |
| `test-seed-ai-usage` | insert `ai_usage` rows |

- **`pnpm run check`.** `typecheck` (`i18n:compile`, then `tsgo --noEmit`), `lint` (`oxlint`), `test` (`vitest run`), `test:e2e` (`playwright test`), joined with `&&`.
- **Fixed port.** Dev, preview, and Playwright all use `127.0.0.1:3000`. `reuseExistingServer` is `false`, so E2E cannot start while another process holds port 3000 *(inferred from the Playwright option)*.

## 10. CI and Docker

- **CI.** `.github/workflows/ci.yml` runs on pull requests and on pushes to `main`. The `check` job uses Node 22, `pnpm install --frozen-lockfile`, installs Chromium, and runs `pnpm run check`. It uploads `playwright-report/` on failure. The `docker` job runs only on a push to `main` after `check` passes. It pushes two images to GHCR, each tagged with the commit SHA and `latest`: the app (`ghcr.io/<repo>`) and the budget engine (`ghcr.io/<repo>/budget-engine`), as two separate metadata and build steps. No deploy job exists.
- **Docker.** `Dockerfile` has two `node:22-bookworm-slim` stages. The build stage runs `pnpm run build`. The runtime stage copies `.output` and `drizzle/`, runs as user `node`, and starts `node .output/server/index.mjs`. The health check calls `/health`. `/health/ready` checks the database with `SELECT 1` and the AI backend.
- **Budget engine image.** `services/budget-engine/Dockerfile` has two `python:3.12-slim` stages. The build stage copies `uv` and runs `uv sync --locked --no-dev --no-install-project`. The runtime stage holds only `/app/.venv` and `budget_engine/`, runs as `10001:10001`, and starts `python -m budget_engine --host 0.0.0.0 --port 8001`. It has a health check on `/health` and no `EXPOSE`. The engine has no authentication, so it runs only on an internal network shared with the app and is never published on a host port. The app reaches it through `BUDGET_ENGINE_URL`. See `docs/runbooks/deploy.md`.
- **Build detail.** `scripts/copy-pglite-assets.mjs` copies the PGlite wasm files into `.output/server/_libs/` after `vite build`.
- **Missing references.** The CI file names `features/104`. `CLAUDE.md` names `todo.md`. `.env.example` names `docs/self-hosted-llm.md`. None of these files are in the repository.

## 11. Conventions a new feature must follow

From `CLAUDE.md` (identical to `AGENTS.md`):

- Use `pnpm`, never `npm`.
- Run `pnpm run check` after every piece of work.
- Route components import only server functions.
- Put `createServerFn` wrappers in `*.functions.ts` with `inputValidator`. Put server-only logic in `*.server.ts`.
- Call server functions through `useServerFn` with `useQuery` and `useMutation`. Define query keys as module-level `const` tuples. Invalidate them after each mutation. Check mutation results for `{ error }`.
- Write Playwright E2E tests for every user-facing feature, before or with the implementation. Cover the happy path, error paths, and edge cases. Use `getByRole` and `getByLabel`. Use unique entities per test.
- Do not start or stop the server by hand for E2E.
- Put all UI text in `messages/en.json` and use `m.*()`. Run `pnpm run i18n:compile` after adding keys.
- Read the TanStack Start documentation before working with it.

From the code, not from `CLAUDE.md`:

- Store money as integer minor units and convert only through `src/lib/money.ts`.
- Verify ownership in the same query as the id lookup (`ownership.server.ts` header).
- Gate plan features through `getEntitlements()`, not in UI code (`billing.server.ts` header).
- Do not log financial content (`logger.ts` header).

## 12. Extension points for monthly category budgets

Each row maps one acceptance criterion in `TASK.md` to the existing modules it touches.

| Acceptance criterion | Existing modules it touches |
| --- | --- |
| New "Budgets" page in the main navigation | `navItems` in `src/components/sidebar.tsx`. A new file under `src/routes/_authed/`. `src/routeTree.gen.ts` regenerates. `nav_*` keys in `messages/en.json`. |
| Add, change the limit, remove | A new table in `src/db/schema.ts` and a migration. A new `*.functions.ts` and `*.server.ts` pair modelled on `categories.functions.ts`. `ownedEntityExists("category", ...)` for the category check. `parseAmountToMinor()` and `minorToInputValue()` for the limit field. |
| Show limit, spent, left, and over-budget state | The expense definition in `analytics.server.ts` (`amount_minor < 0`, `SUM(ABS(...))`). `formatMinor()`. The currency label choice in section 8. |
| Parent budget includes subcategories | `categories.parent_id`. No existing query walks the full tree. `deleteCategory.collectChildren` and `updateCategory` show the two in-code traversal styles. |
| Only spending counts | Same sign rule as `getDashboardSummaryInternal`: positive rows are excluded, not netted. |
| Budgets reset every month | `transactions.date` as a `YYYY-MM-DD` string. `monthStart()` in `ai-usage.server.ts` is the existing UTC month helper. `getPeriodDates()` in `dashboard.tsx` is the existing local-time one. |
| Email when over budget, at most one per budget per month (built: `src/server/budget-alerts.server.ts`, `docs/flows/budget-alerts.md`) | `sendEmail()` and `m.email_*` messages. `users.email` is nullable. Every writer of `transactions` can cross a limit (list in section 13). `GET /test-emails` for assertions. |
| Free plan up to 3 budgets, Pro unlimited | `Entitlements` and `entitlementsForPlan()`. `checkAccountLimit()` as the pattern. `env.ts` for a configurable limit. `getBillingStatus` and `billing.tsx` for the usage display. `test-set-plan` for E2E. |
| Budgets are user data | The nine places in section 7. |
| Must not break existing functionality | Section 13. |

## 13. Risks for a budgets feature

**Category deletion with a new table that references `categories`. (Handled for `budgets`: `deleteCategoryForUser` in `src/server/categories.server.ts` runs in one `db.transaction`. Its first statement locks the user row with `SELECT ... FOR UPDATE`, the lock `createBudgetForUser` takes. It deletes the budgets of the deleted subtree, filtered by `user_id`, before the categories delete, and never moves them to the reassignment target. It returns `{ error: "Cannot reassign transactions to a subcategory of the category being deleted" }`, before any write, when the target is in the deleted subtree. A failed delete leaves no half-done state. The text below describes the starter code.)** `deleteCategory` in `src/server/categories.functions.ts` runs five statements with no transaction: collect descendants, reassign or null `transactions.category_id`, null `receipt_items.category_id`, delete `categorization_rules`, delete `categories`. All foreign keys are `ON DELETE no action`. If a budgets table has a foreign key to `categories.id` with the default action and `deleteCategory` is not changed, the last statement fails with a foreign-key violation for any category that has a budget, or whose descendant has one *(inferred from the constraint semantics, not run)*. The earlier statements stay applied, because no transaction wraps them. The user's transactions lose their category and the rules are gone, while the category remains. `tests/e2e/categories.spec.ts` covers deletion today without budgets, so it would not catch this. The fix belongs in `deleteCategory` or in the constraint's `ON DELETE` action. That choice is open.

Other risks:

1. **`deleteCategory` trusts the id.** (Done: `deleteCategoryForUser` calls `ownedEntityExists("category", userId, data.id, tx)` first inside its transaction, so the `"Category not found"` branch runs for another user's id, and the rules, budgets and categories deletes filter by `user_id`. `tests/categories-delete.test.ts` covers the cross-tenant refusal. The text below describes the starter code.) The last three statements filter by category id only, with no `user_id` filter, and `allIdsToDelete` always contains `data.id`. The `"Category not found"` branch cannot run. A signed-in user who passes another user's category id reaches the unscoped deletes *(inferred from the code, not run)*. A budgets cleanup added here in the same style would copy the gap.
2. **`hardDeleteUser` order.** (Done for `budgets`.) A budgets delete must come before the `categories` delete. Otherwise the transaction fails and rolls back. `sweepExpiredDeletions()` has no `try` around each user, so one failure stops the sweep for every later user until the next hour.
3. **Entitlements test.** `tests/billing.test.ts:59` compares `entitlementsForPlan()` with `toEqual` on the whole object. A new field fails that test until the test is updated.
4. **Many transaction writers.** Spending changes through `createTransaction`, `updateTransaction`, `deleteTransaction` (`transactions.functions.ts`), `confirmImport` and `deleteImportBatch` (`imports.functions.ts`), `saveReceiptAndLink` (`receipts.functions.ts`), `applyRuleToExisting` and `reCategorizeTransactions` (`categorization.functions.ts`), and `deleteCategory`. An over-budget check wired into only some of them misses the others. `confirmImport` inserts many rows at once.
5. **Email idempotency.** "One email per budget per month" needs a stored marker. Process memory is not enough, because `rate-limit.ts` state is lost on restart and E2E shares one server. A failing Resend call throws from `sendEmail()`. An awaited send inside a transaction write would fail the user's request.
6. **Month boundary.** Three definitions exist: UTC (`monthStart`), browser local time (`getPeriodDates`), and the stored date string. A budget month must pick one. Tests that run near midnight on the last day of a month can differ between the browser and the server.
7. **Mixed currencies.** Accounts carry a currency, but no aggregate converts or separates by it. A budget limit has no currency today. Summing a PLN account and a USD account against one limit repeats the dashboard's behavior.
8. **Tree depth.** Categories can nest deeper than two levels. The one-level `getTopCategory()` approach would undercount a budget on a root category.
9. **Log redaction.** (`limit_minor`, `spent_minor` and `remaining_minor` are now redacted.) A new money field with a name other than `amount` or `amount_minor`, for example `limit_minor`, is not redacted by `logger.ts`.
10. **Integer range.** `amount_minor` is a 32-bit `integer`, about 21.4 million major units. A limit column of the same type has the same ceiling.
11. **Limit races.** (`checkBudgetLimit` runs under a row lock, see section 5.) `checkAccountLimit` counts and then inserts without a lock. A budgets check in the same style lets two parallel requests pass the limit. A unique index on user and category would stop duplicate budgets for one category, which the count check alone does not.
12. **Scheduling.** The only scheduler is the in-process hourly loop, and it is off in test mode. Any monthly or periodic budget job needs its own `test-*` trigger to be testable.
13. **Generated artifacts.** A new route changes `src/routeTree.gen.ts`. New messages need `i18n:compile`. A schema change without a generated migration still passes `assertSchemaUpToDate()`, which only counts migrations, and then queries fail *(inferred)*.
14. **Port 3000.** `pnpm run check` fails at the E2E step while a dev server is running.
