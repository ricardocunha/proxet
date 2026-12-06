# Final review: monthly category budgets

Date: 2026-12-04. Reviewed: `main` at `7bfe218`, after PRs #2, #6, #7 and #8.

This review lists defects in the budgets implementation. Nothing was fixed. Every finding has a file and line on `main` and a concrete failing scenario. Each is labelled with how it was established:

- **Reproduced:** a test or command was run and showed the failure.
- **Traced:** the failure follows from the cited lines, but was not run.

Scope:

- **Code** and **Architecture:** `git diff 5c6a957 main`, which is the budgets work.
- **Security:** `git diff c272a40 main`, from the starter import. That range also includes the earlier category-deletion fix `25dc5c2`.
- Starter code is in scope only where the budgets work relies on it. Findings that already existed in the starter are marked **base**.

The architecture tests are on `main`, under `tests/review/`, merged from the branch `review/races-bottlenecks`. See [How to rerun the architecture tests](#how-to-rerun-the-architecture-tests).

## Summary

| Section | High | Medium | Low |
|---|---|---|---|
| Code | 0 | 4 | 10 |
| Security | 0 | 2 | 7 |

Architecture: of the 11 scenarios, 4 are correct, 6 partly correct and 1 incorrect.

What to fix first:

1. **Raising a limit while over cancels the month's email** (C1). Three reviewers found it independently, and two tests fail on it.
2. **The deployed image cannot compute budgets or send alerts** (C4). There is no engine image.
3. **Typed limits are saved as different amounts** (C3). For example, "1.500,00" is saved as 1.50.
4. **Deleting a category can lose its budgets** (C2, A6). Two paths do this: a subcategory as the reassignment target, and a race with budget create.
5. **One user can stall the engine for everyone** (S1). A deep category chain blocks the event loop for seconds to tens of seconds.
6. **A database error returns SQL and the limit amount to the client, and logs them** (S2).

### Status after the fixes (2026-12-06)

The findings below were found on `7bfe218` and are kept as written. The six fix-first items were then fixed through the factory, one issue each, each test-first:

| Item | Issue | PR | Merge commit | Evidence |
|---|---|---|---|---|
| C1 | #9 | #15 | `f685597` | Both "4 > a limit raise ..." race tests pass on Postgres. The parallel one lost the alert in 0 of 50 attempts, down from 46. |
| C4 | #10 | #16 | `51383e4` | `scripts/smoke-images.sh` failed before the engine image existed and passes after it. Its `--no-engine` control still fails. |
| C3 | #11 | #17 | `a5319cd` | `parseLimit` accepts only `^\d+(\.\d{1,2})?$`. "2k", "1.500,00" and the other misread values return `invalid_limit`. |
| C2, A6 | #12 | #18 | `a3a989e` | Race scenario 6 passes on Postgres in three runs of 50, with no throws and no half-done delete. A subcategory target is refused before any write. |
| S1 | #13 | #20 | `e2f45ac` | A 30,000-category chain took 86 s before and 0.087 s after, and `/health` during a 15,000-category request went from 11.7 s to 0.042 s, both on a loaded machine. The 30k/10k ratio is 4.6 to 4.7 against a target of about 3, and request parsing accounts for the extra growth. |
| S2 | #14 | #19 | `66a32c4` | A NUL or control character in a budget id fails input validation, and the response and log carry no SQL or amount. Other database failures still log their parameters through the starter's error handling. |

Still open: the low findings in each section, and the S2 remainder above. Review also noted two problems that predate the fixes: request bodies have no size cap in the engine or the app (S6, S7), and at 390 px the header's "Sign out" button wraps.

---

## Code

Sorted by severity. Where several reviewers found the same defect, it appears once.

### C1. Raising a limit, or saving it unchanged, while over cancels the month's email

- **Severity:** medium
- **File:** `src/server/budgets.server.ts:126`, which calls `suppressIfOver` (`:138-171`) on every limit update.
- **Scenario:**
  - A budget has a limit of 100.00 and 90.00 spent.
  - A 20.00 expense brings spending to 110.00. Its alert check has not claimed the ledger row yet. This also happens if the engine was down, or if the first send failed and the sweep owes a retry.
  - The user raises the limit to 105.00. The budget is still over.
  - **Observed:** `suppressIfOver` writes `outcome = suppressed`. No email is sent that month, and no later check or sweep sends one.
  - **Expected:** one email. Design section 7 suppresses only when a budget is "created or limit lowered while already over". A raise or an unchanged save is neither.
- **Evidence:** reproduced four ways.
  - A deterministic test on real Postgres fails: `expected ['suppressed'] to deeply equal ['sent']`.
  - A parallel version lost the alert in 46 of 50 attempts on Postgres.
  - Two scratch tests from the server and alerts reviewers printed `LEDGER ["suppressed"]` / `SWEEP SENT 0` and `R1 ledger [ 'suppressed' ] emails 0`.
  - The tests are in `tests/review/races.review.ts`, under "4 > a limit raise ...".
- **Breaks:** TASK.md, "User gets an email when they go over a budget".

### C2. Deleting a category with a subcategory as the reassignment target deletes its budgets, then fails

- **Severity:** medium
- **File:** `src/server/categories.server.ts:42-139`. There is no transaction. The budget deletes are at `:101-129`, and the target check at `:43` excludes only the category itself.
- **Scenario:**
  - Category P has a child C, a budget, and a transaction.
  - In the delete dialog the user picks C as the reassignment target. `src/routes/_authed/categories.tsx:683` offers every category except P.
  - The server moves the transactions to C and deletes the budget, its ledger rows and the rules. The final `delete from categories where id in (C, P)` then fails on the transactions foreign key.
  - **Observed:** the request throws. Both categories still exist, and the budget is gone.
  - **Expected:** a descendant target is rejected before any write, or the whole delete runs in one transaction.
- **Evidence:** reproduced with a scratch test: `CATEGORIES LEFT ["P","C"] BUDGETS LEFT 0`.
- **Note:** the foreign-key failure itself is **base**. The budgets work adds the data loss.

### C3. The limit field saves a different amount than the user typed, with no error

- **Severity:** medium
- **File:** `src/lib/budget-limit.ts:15` uses the starter's `parseAmountToMinor` (`src/lib/money.ts:17-24`). That function strips letters, and once a "." is present it treats every "," as a thousands separator.
- **Scenario:** the app's currency is PLN.

  | Typed | Saved |
  |---|---|
  | "1.500,00" or "1,500" (1,500 in Polish notation) | 1.50 |
  | "2k" | 2.00 |
  | "1e3" | 13.00 |
  | "0x10" | 10.00 |
  | "12abc34" | 1234.00 |

  - The page uses the same parser, so the user sees no error.
  - A 1.50 limit then shows "over" and sends an alert email right away.
  - **Expected:** `invalid_limit` for input that holds letters or mixes separators ambiguously, or the amount the user meant.
- **Evidence:** reproduced by three reviewers with scratch tests, for example `{"1.234,56":123,"2k":200,"1e3":1300,"abc5":500}`.
- **Test gap:** the E2E test "rejects an invalid limit" tries only "abc", "0" and "-5".

### C4. The Docker image has no budget engine, so a deployed build never shows spending or sends alerts

- **Severity:** medium
- **File:**
  - The root `Dockerfile:27-29` copies only `.output` and `drizzle`, and the work left it unchanged.
  - The CI image job, `.github/workflows/ci.yml:41-70`, builds only that file.
  - `src/server/env.ts:280-283` defaults `BUDGET_ENGINE_URL` to `http://127.0.0.1:8001`.
- **Scenario:**
  - Run the image CI pushes from `main`. Nothing listens on 8001 inside the container.
  - **Observed:** every overview returns `engineAvailable: false`, so the page always shows dashes and the engine-down banner. Every alert check logs "engine unavailable" and sends nothing.
  - **Expected:** design section 8 and ADR 0001 call for `services/budget-engine/Dockerfile` on `python:3.12-slim` and a second image pushed by CI.
- **Evidence:** traced. `services/budget-engine/Dockerfile` does not exist. No user hits this yet, because the deploy job is still a comment (`ci.yml:72-75`).

### C5. A budget created while already over can still get an email

- **Severity:** low
- **File:** `src/server/budgets.server.ts:70-102`. The insert commits at `:100`. `suppressIfOver` runs at `:102`, after an engine call of up to 2 s.
- **Scenario:**
  - A user creates a budget on a category that is already over.
  - Before the `suppressed` row is written, another check for the same user runs. That can be the hourly sweep or a write from another tab.
  - **Observed:** that check claims `sent` and sends an email. `suppressIfOver`'s `ON CONFLICT DO NOTHING` keeps the `sent` row.
  - **Expected:** no email. This is the confirmed design decision, "Budget created ... while already over: No email".
- **Evidence:** reproduced with a scratch test: `R3 ledger [ 'sent' ] emails 1`.

### C6. A budget removed during a check stops the email for the user's other over budgets

- **Severity:** low
- **File:** `src/server/budget-alerts.server.ts:119-137`. Nothing guards the claim insert, so a foreign-key error ends the loop.
- **Scenario:**
  - Budgets A and B are both over, and neither has been emailed.
  - A write starts a check. While the engine call is in flight, the user removes A.
  - **Observed:** the claim insert for A fails on `budget_notifications.budget_id` and throws. B is not emailed until the hourly sweep.
  - **Expected:** A is skipped and B is emailed now.
- **Evidence:** reproduced with a scratch test: `R2 thrown Failed query: insert into "budget_notifications" ... emails 0`.

### C7. Remove budget can fail with a foreign-key error during a concurrent check

- **Severity:** low
- **File:** `src/server/budgets.server.ts:188-203`. The same order of statements is in `hardDeleteUser` (`src/server/compliance.server.ts`).
- **Scenario:**
  - `deleteBudgetForUser` deletes the ledger rows, then the budget, in one READ COMMITTED transaction.
  - A check's claim insert (`budget-alerts.server.ts:121`) commits between the two statements.
  - **Observed:** `DELETE FROM budgets` raises 23503 and the transaction rolls back. The user's Remove returns a server error, while the email still goes out.
  - **Expected:** the delete wins against an in-flight claim. Two ways to get that: lock the budget row first, or use `ON DELETE CASCADE` on the ledger foreign key.
  - **Also affects account deletion:** the compliance and budget sweeps start at the same moment (`maintenance.server.ts:23-29`). If they collide, account deletion rolls back for an hour.
- **Evidence:** traced. The foreign key is `ON DELETE no action` (`drizzle/0005_nostalgic_stryfe.sql`). The in-memory test database runs one connection at a time, so it cannot show this.

### C8. After Save, Remove or Add, the page shows old data for up to 2 s

- **Severity:** low
- **File:**
  - `src/routes/_authed/budgets.tsx:117-135`: `onSuccess` starts `invalidateQueries` with `void` and does not wait for it.
  - `src/components/budgets-table.tsx:79` and `:128`: the remove dialog and the edit row close as soon as the mutation returns.
- **Scenario:**
  - The user changes a limit from 250 to 400 and clicks Save.
  - **Observed:** the edit row closes, and the row still shows "250.00 PLN" until the overview refetch returns. That refetch waits for the engine, for up to 2,000 ms.
  - After Remove, the row stays for the same time.
  - After Add, the new row is missing, the category is still offered and the usage count is old. Submitting again in that window gets "This category already has a budget."
  - **Expected:** the row shows the saved state when the action closes.
- **Evidence:** traced.

### C9. A failed page query shows "Loading..." forever, or hides the add form without saying why

- **Severity:** low
- **File:** `src/routes/_authed/budgets.tsx:98-115` and `:192-218`. No code reads the queries' error state.
- **Scenario:**
  - `getBudgetsOverview` fails for a reason other than the engine, for example the budgets query at `budgets.server.ts:249`. After React Query's 3 retries, the page keeps showing "Loading...".
  - If `getBillingStatus` fails, neither the add form nor the limit-reached message renders.
  - **Expected:** an error message and a retry, per the CLAUDE.md rule "Handle errors".
- **Evidence:** traced.

### C10. The free-plan race test cannot fail

- **Severity:** low
- **File:** `tests/budgets.test.ts:363-389`, which protects the row lock at `src/server/budgets.server.ts:71-75`.
- **Scenario:**
  - Remove the `SELECT ... FOR UPDATE` from `createBudgetForUser`.
  - **Observed:** the test still passes. PGlite runs transactions one at a time, so the three count-then-insert transactions never overlap.
  - The production code is correct: on real Postgres, 50 of 50 attempts ended with 3 budgets (A1).
  - **Expected:** a test that fails without the lock.
- **Evidence:** reproduced. The same transaction without the lock gives `["ok","limit","limit"]`, the result the test asserts.

### C11. No E2E test catches a stale Budgets page after client-side navigation

- **Severity:** low
- **File:** `tests/e2e/budgets.spec.ts:259, 272, 296, 315, 325, 350, 359, 473`. Each test reaches the page with `page.goto("/budgets")`, a full page load with an empty cache.
- **Scenario:**
  - A real user adds a transaction, then clicks the Budgets sidebar link. That navigation reuses the cached `["budgets"]` data.
  - Only `staleTime: 0` and `refetchOnMount: true` (`budgets.tsx:101-102`) keep the figures fresh, because the Transactions page never invalidates `["budgets"]`.
  - **Observed:** if either option were removed, users would see old figures and no over badge, and every test would still pass.
  - **Expected:** one test that adds a transaction and then opens Budgets through the sidebar. This follows the CLAUDE.md E2E rule on "stale data scenarios".
- **Evidence:** traced.

### C12. `pnpm run check` does not run the Python tests

- **Severity:** low
- **File:** `package.json:23`. `services/budget-engine/tests/test_wiring.py:68-69` pins the current script.
- **Scenario:**
  - Change `>` to `>=` at `engine.py:50`, then run `pnpm run check` locally. It can pass, because `check` never calls `test:py`.
  - **Expected:** ADR 0001 says `check` must run the Python tests, and design section 10 says it runs `test:py` after `test`. CLAUDE.md treats `check` as the one command that runs every check.
  - CI is not affected, because it runs `test:py` as its own step.
- **Evidence:** traced.

### C13. The engine accepts a month written with non-ASCII digits

- **Severity:** low
- **File:** `services/budget-engine/budget_engine/models.py:36`.
- **Scenario:**
  - `POST /v1/evaluate` with `"month": "٢٠٢٦-12"` or `"２０２６-12"`.
  - **Observed:** 200 with computed figures. Pydantic's Rust regex `\d` matches any Unicode digit, and `int()` at `engine.py:15` accepts them.
  - **Expected:** 422, per design section 3.
  - The app always sends ASCII months, so only a client other than the app reaches this.
- **Evidence:** reproduced: `unicode month 200 {"contract_version":1,"month":"٢٠٢٦-12",...}`.

### C14. The query cache survives logout (base, extended to budgets)

- **Severity:** low
- **File:** `src/routes/logout.tsx:5-8`. Nothing calls `queryClient.clear()`.
- **Scenario:**
  - User A opens Budgets and signs out.
  - User B signs in on the same tab within 5 minutes and opens Budgets.
  - **Observed:** A's budgets, category names, limits and plan usage render until B's refetch returns.
  - **Expected:** the cache is cleared on logout.
  - **Base:** the starter's categories and transactions data have the same gap.
- **Evidence:** traced.

The Architecture section adds three more code defects found under concurrency or load:

- A5: a failed check before midnight is retried for the wrong month.
- A6: a category delete racing a budget create returns a 500.
- A8: budget create and edit wait 2 s on a hanging engine.

---

## Security

### Answers to the six questions

#### 1. Can user B read, change or delete user A's budget by id, or create a budget on A's category?

**No.**

- **Tests run:**
  - A two-user Vitest test called every budgets server helper on the in-memory database. All 23 cases passed: B's overview is empty, and update, delete and create on A's parent or child category each return `not_found`. A's rows are unchanged.
  - The same calls over the real RPC wire, using two session cookies on a `TEST_MODE` dev server, also returned `not_found`.
  - Sending `userId` or `user_id` in the payload changes nothing, because zod strips unknown keys.
  - An anonymous call gets 401.
- **Code that decides it:**
  - Every handler takes the user id from the session through `requireUserId()` (`src/server/budgets.functions.ts:38, 46, 54, 62`). No input schema has a user field.
  - Every query filters by `user_id` in the same statement:
    - `src/server/budgets.server.ts`: create through `ownedEntityExists` (`:76`), update (`:117-118`), delete (`:193-200`) and the overview (`:258-265`).
    - The engine request (`budget-engine.server.ts:171, 180, 191`).

#### 2. Is the Python service reachable from anything but the app, in dev, in E2E, in Docker and in CI?

**No in dev, E2E and CI. In Docker the engine does not exist (C4). Nothing authenticates the app and the engine to each other.**

- **Dev:** `services/budget-engine/budget_engine/__main__.py:15-16` defaults to `--host 127.0.0.1 --port 8001`. The engine was started and checked: `lsof` showed `127.0.0.1:8092 (LISTEN)`, and the machine's LAN address refused connections (curl exit 7).
- **E2E:** `playwright.config.ts:63-72` starts the same command on `127.0.0.1:8001` with `reuseExistingServer: false`. A squatter already on 8001 therefore fails the run.
- **CI:** pytest uses FastAPI's in-process `TestClient`, which opens no socket. The E2E step uses the Playwright config above.
- **Docker:** the image holds no Python and no engine (`Dockerfile:27-29`), and it exposes only port 3000.
- **What a process on the same host can do:**
  - **Call the engine.** It holds no state, so the caller learns nothing it did not send. A browser page can make the engine do work with a cross-origin `text/plain` POST, but cannot read the answer. This was reproduced: a POST with `Origin: https://evil.example` returned 200 with no CORS headers.
  - **Impersonate the engine, if it binds 8001 first** (S4).

#### 3. Does any log line, error message or email contain an amount or a transaction description?

**Partly.**

- **No transaction description reaches a log, an error or an email.**
- **Email: amounts, by design.** The over-budget email states the limit, spent and over amounts (`src/server/budget-alerts.server.ts:192-203`, `messages/en.json:383`). `docs/design/budgets.md:233` requires that, so it is not a finding. The email is plain text.
- **Explicit log calls: no amounts.** Every logger call the work added carries only ids, the month, counts or an error class name. The calls are at:
  - `budget-alerts.server.ts:100, 149-157, 216-219, 259-265`
  - `budgets.server.ts:150, 173-176, 277`
  - Python `app.py:51, 57-59, 84-90`, where the 422 path uses `include_input=False`
- **Gap, reproduced: an unexpected database error logs the amount** (S2).
  - The global error handler logs the whole error (`src/server/observability.server.ts:27-30`). Drizzle's message includes the SQL parameters, which include `limit_minor`.
  - A scratch test logged `params: zz-sec-b,zz-sec-user,zz-sec-missing-cat,987654`.
  - Pino redaction (`src/server/logger.ts:15-35`) matches keys, not text inside `err.message`.
- **Latent:** redaction misses camelCase keys (`limitMinor`, `spentMinor`, `remainingMinor`) and anything two levels deep. No current call passes those.

#### 4. Do the test-only routes, including /test-demo-budgets, return 404 without TEST_MODE=1?

**Yes, for the method each route defines.**

- **Tested:** the app was started without `TEST_MODE` and all nine `test-*` routes were called with GET, POST and HEAD. Each returned 404 "Not available" for the method it defines. That includes `test-demo-budgets`, `test-run-budget-sweep` and `test-backdate`. The server log showed no test-route work.
- **Code that decides it:** `if (process.env.TEST_MODE !== "1") return 404` is the first statement of every handler, for example `src/routes/test-demo-budgets.ts:29` and `src/routes/test-run-budget-sweep.ts:12`. `TEST_MODE` is set only in `playwright.config.ts:47`. Neither the Dockerfile nor CI sets it.
- **What runs before the gate:** the shared middleware and the one-time DB setup. Neither is controlled by test-route input.
- **Caveat:** a method the route does not define gets the 200 app shell instead of 404, and no route code runs (S8).

#### 5. Are the new dependencies pinned in both lockfiles?

**Yes in both lockfiles, but CI does not enforce the Python one** (S5).

- **JavaScript:** no new packages. The `package.json` diff adds only the `test:py` and `engine` scripts, and `pnpm-lock.yaml` is unchanged.
- **Python:** `uv.lock` pins all 28 packages to exact versions, with 236 sha256 hashes. `uv lock --check` and `uv sync --locked --dry-run` both report no changes.
  - `httpx2` was checked for typosquatting. It is the real `pydantic/httpx2`, a dev-only dependency that Starlette's TestClient imports.
- **Enforcement:**
  - CI installs Node with `--frozen-lockfile`.
  - The Python checks run through `uv run` with no `--locked` (`package.json:18`, `ci.yml:30-31`), and the uv version is not pinned.
  - The new `astral-sh/setup-uv@v7` action is pinned by tag, not by commit SHA. The starter's actions are pinned the same way.

#### 6. Does a malformed or very large request to a budgets server function, or to the Python service, fail cleanly?

**Partly.** Most bad input gets a clean, typed answer. Four inputs do not.

**Rejected cleanly (tested):**

- **Server functions:**
  - a limit over 32 characters, a wrong type, or a missing limit (zod)
  - `-5`, `NaN`, Arabic-Indic and fullwidth digits (`invalid_limit`)
  - SQL text and non-uuid ids (`not_found`, because queries are parameterized)
  - an object in place of an id (zod)
- **Python service:**
  - bad JSON, an empty body or `[]` (422)
  - a wrong `contract_version` (422)
  - extra fields, with the value not echoed (422)
  - float or string amounts (422)
  - numbers with 5,000 digits (422)
  - 100k nested arrays (422 in 0 ms)
  - self- and two-node category loops (200, and the walk terminates)
  - amounts beyond int64 (200 from the engine, but the app's `z.int()` rejects them and shows the engine as unavailable, so this fails closed)

**Not clean:**

- A deep category chain stalls the engine for every user (S1).
- A NUL byte in an id returns the raw SQL error and the limit amount (S2).
- The engine has no request size cap (S6).
- Server-function bodies are parsed before the session check (S7, **base**).

### Security findings

#### S1. A deep category chain makes the engine take quadratic time and blocks it for every user

- **Severity:** medium
- **File:**
  - `services/budget-engine/budget_engine/engine.py:33-40`: the ancestor walk runs once per category with spending.
  - `services/budget-engine/budget_engine/app.py:70-78`: the CPU work runs synchronously inside an `async def` handler on one uvicorn process.
- **Scenario:**
  - A signed-in user creates N nested categories. Nothing limits how many categories a user creates, how deep they nest, or how fast.
  - The user adds one expense to each category and one budget anywhere. Every overview, budget write and sweep then sends the whole tree.
  - **Observed:**

    | Chain length | Evaluation time |
    |---|---|
    | 1,000 | 0.04 s |
    | 10,000 | 3.81 s |
    | 30,000 | 40.06 s |

    Going from 10,000 to 30,000 is 3x the size for 10.5x the time, which matches N².
  - While a 15,000-category chain was being evaluated, `/health` took 8.58 s. The app gives up after 2 s, but the engine keeps computing, so every user's budgets show "engine unavailable".
  - **Expected:** time linear in the request, or a cap on tree size or depth. One user's request must not stall the others.
- **Evidence:** reproduced against the running engine.

#### S2. A database error in a budget write returns the SQL and the limit amount to the client, and logs them

- **Severity:** medium
- **File:**
  - `src/server/budgets.functions.ts:21-34`: `z.string().min(1)` lets `\u0000` through.
  - `src/server/budgets.server.ts:76, 83-94, 114-124, 189-202`: database errors are not handled.
  - `src/start.ts:18-31` and `src/server/observability.server.ts:27-30`: the error is serialised to the caller and logged.
- **Scenario:**
  - A signed-in user calls `updateBudgetLimit` with `{ id: "a\u0000b", limit: "12345.67" }`. Postgres text rejects the NUL byte.
  - **Observed:** the RPC response contains `Failed query: update "budgets" set "limit_minor" = $1 ... params: 1234567,...,<userId>`. The server log gets the same text at error level, and it is passed to `captureError`.
  - `deleteBudget` and `createBudget` (through `categoryId`) behave the same way.
  - Any other database failure in these statements logs the amount too: a lost connection, a pool timeout, or the category-delete race in A6.
  - **Expected:** a clean `not_found` or validation error, with no SQL and no amounts in the response or the logs ("never log financial contents", `src/server/logger.ts:9-10`).
- **Evidence:** reproduced over the RPC wire and with a scratch test.

#### S3. The budgets export does not neutralise spreadsheet formulas

- **Severity:** low
- **File:** `src/server/compliance.server.ts:38-39` (`toCsv`) and `:242-254` (`budgets.csv`).
- **Scenario:**
  - A category is named `=HYPERLINK("http://attacker","click")`.
  - **Observed:** `budgets.csv` contains `"=HYPERLINK(""http://attacker"",""click"")"`, which runs as a formula in Excel or Sheets.
  - **Expected:** cells starting with `=`, `+`, `-`, `@`, tab or carriage return get a `'` prefix.
  - The impact is limited, because the export holds only the user's own data.
  - **Base:** `categories.csv` and `transactions.csv` use the same `toCsv`.
- **Evidence:** reproduced.

#### S4. The app trusts any process listening on the engine port

- **Severity:** low
- **File:** `src/server/budget-engine.server.ts:119-135` and `src/server/budget-alerts.server.ts:198-200`.
- **Scenario:**
  - The engine is not running, or starts late, and a local process binds `127.0.0.1:8001` first.
  - It returns schema-valid results with the right budget ids, but invented figures and `notify: true`.
  - **Observed:** the client checks the schema, the month and the budget id order, but not that `limit_minor` matches what it sent. So `/budgets` shows the forged figures, and one email per budget per month goes out stating them. The fake can also suppress real alerts.
  - **Expected:** at minimum, the client compares each `limit_minor` with the limit it sent. Full protection needs the network isolation or authentication the design defers (`docs/design/budgets.md:246`, `:370`).
- **Evidence:** traced.

#### S5. CI does not enforce `uv.lock`

- **Severity:** low
- **File:** `package.json:18` and `.github/workflows/ci.yml:30-31`.
- **Scenario:**
  - Someone edits `pyproject.toml` without re-locking.
  - **Observed:** `uv run` resolves again against live PyPI and the check passes.
  - **Expected:** `uv run --locked`, or `UV_LOCKED=1` in CI, fails on drift, the same way `pnpm install --frozen-lockfile` does.
  - The uv version and `astral-sh/setup-uv@v7` are also not pinned to an exact version or a SHA.
- **Evidence:** traced. The lock matches today.

#### S6. The engine has no request size cap and keeps the memory

- **Severity:** low, because the engine listens on loopback only.
- **File:**
  - `services/budget-engine/budget_engine/app.py:72`: `await request.body()` reads everything.
  - `services/budget-engine/budget_engine/__main__.py:19`: no limit is configured.
- **Scenario:**
  - A local process POSTs a 200 MB body.
  - **Observed:** 422 after 0.28 s, and engine memory grows from 37 MB to 832 MB and stays there. A 1M-transaction request (64 MB) is processed in full.
  - **Expected:** 413 above a cap set from the largest real request.
- **Evidence:** reproduced.

#### S7. Server-function bodies are parsed before the session check, with no size cap (base)

- **Severity:** low
- **File:** `src/server/budgets.functions.ts:21-34`. Only `limit` has a `.max()`. TanStack Start parses the payload before `requireUserId()` runs.
- **Scenario:**
  - An anonymous client POSTs a 200 MB `deleteBudget` payload.
  - **Observed:** 401 after 460 ms, with server memory up about 500 MB.
  - **Expected:** the request is rejected by size before parsing.
  - This applies to every server function in the app. The budgets functions add `id` and `categoryId` fields with no maximum length.
- **Evidence:** reproduced.

#### S8. Test-only routes return the app shell for methods they do not define

- **Severity:** low. No handler code runs, but the response reveals that the route exists.
- **File:** `src/routes/test-demo-budgets.ts:28` (GET only) and `src/routes/test-run-budget-sweep.ts:12` (POST only). The seven older test routes follow the same pattern.
- **Scenario:**
  - Without `TEST_MODE`, send `POST /test-demo-budgets`.
  - **Observed:** 200 with the HTML shell, while an unknown path returns 404.
  - **Expected:** 404 for every method.
- **Evidence:** reproduced.

#### S9. A deployed build would push operators to improvise the engine's exposure

- **Severity:** low
- **File:** see C4.
- **Scenario:**
  - There is no engine image, no compose file and no private-network definition.
  - **Observed:** to get budgets working, an operator would have to run the engine some other way. The obvious way, `--host 0.0.0.0`, exposes an unauthenticated service.
  - **Expected:** an engine image on a private network, as in design section 8.
- **Evidence:** traced.

**Checked and clean:**

- **Secrets:** none in the repo or the diff. Only `.env.example` is tracked.
- **SSRF:** `BUDGET_ENGINE_URL` comes from the process environment, and the path is fixed.
- **HTML injection:** the email has no HTML. The page uses no `dangerouslySetInnerHTML` or `innerHTML`.
- **Engine logs:** only method, path, status and duration. No request body, query string or id appears.

---

## Architecture

The race tests ran on Postgres 17 through the production node-postgres pool (max 10), as well as on PGlite. PGlite runs one statement at a time, so it cannot show a race. Each race was tried 50 times with `Promise.all`, with a fresh user per attempt. Unless a scenario says otherwise, the engine was an in-process fake that applies the rules in `engine.py` with 0 to 3 ms of latency.

| # | Scenario | Verdict | Test result |
|---|---|---|---|
| 1 | Two parallel creates, free user with 2 budgets | Correct | Pass, 50/50 on Postgres |
| 2 | Two creates for the same category | Correct | Pass, 50/50 on Postgres |
| 3 | Two writes cross the limit at once | Correct | Pass, 50/50 on Postgres |
| 4 | A write crosses while another commits | Partly correct | 2 pass, 2 fail (C1) |
| 5 | Evaluation spans midnight | Partly correct | 2 pass, 1 fail |
| 6 | Category deleted during budget create | Incorrect | Fail on Postgres, pass on PGlite |
| 7 | 1,000-row CSV import | Correct | Pass |
| 8 | Engine slow or down | Partly correct | 2 pass, 1 fail |
| 9 | 20,000 transactions in a month | Partly correct | Pass. The partial verdict comes from the measurements |
| 10 | Queries per page and per evaluation | Partly correct | 4 pass, 1 fail |
| 11 | Single engine process, no retry | Partly correct | Pass. The partial verdict comes from the measurements |

### A1. Two "add budget" requests at once for a free user with 2 budgets

- **Verdict:** correct. At most 3 budgets exist.
- **Code that decides it:** `src/server/budgets.server.ts:70-82`. The create locks the user's row with `.for("update")`, then counts with `checkBudgetLimit(userId, tx)` (`billing.server.ts:197-201`) in the same transaction. Under READ COMMITTED, the count after the lock wait sees the earlier commit.
- **Test:** `1. parallel creates for a free user with 2 budgets > never leaves more than 3 budgets`. It fires 4 creates at once. On Postgres, all 50 attempts ended with 3 budgets: 1 success and 3 `budget_limit_reached` results, with nothing thrown.
- **Note:** the matching unit test on `main` cannot fail (C10).

### A2. Two creates for the same category

- **Verdict:** correct. The second create is refused with a normal message.
- **Code that decides it:** `src/server/budgets.server.ts:91-95`. The insert uses `.onConflictDoNothing({ target: [user_id, category_id] })`, then `if (inserted.length === 0) return BUDGET_EXISTS;`. `src/server/budgets.functions.ts:42-47` returns that value unchanged, so the client gets `{ code: "budget_exists", error: "This category already has a budget." }`, not a 500.
- **Test:** `2. parallel creates for the same category > one succeeds, the other gets budget_exists as a value, never a throw`. It passed in 50 of 50 attempts on Postgres.
- **Note:** a user already at 2 budgets gets `budget_limit_reached` instead, because the plan check runs first. That message is also normal.

### A3. Two transactions cross the limit at the same moment

- **Verdict:** correct. Exactly one email is sent.
- **Code that decides it:**
  - `src/server/budget-alerts.server.ts:121-137`: the claim is `insert ... onConflictDoNothing({ target: [budget_id, month] }).returning(...)`, and `if (claimed.length === 0) continue;` runs before the send.
  - The unique index `budget_notifications_budget_month_idx` (`src/db/schema.ts:304`) enforces it.
- **Test:** `3. two writes cross the limit at the same moment > sends exactly one email and writes one ledger row`. Each attempt runs two inserts and their checks, plus a sweep check, all at once. On Postgres, 50 of 50 attempts gave 1 email and 1 `sent` row.

### A4. A write crosses the limit while another write is still committing

- **Verdict:** partly correct. A check that reads too early never loses the alert. A limit raise does lose it.
- **Code that decides it:**
  - Each write commits before its check starts. For example, `src/server/transactions.functions.ts:294-306` runs `await db.insert(...)` and then `scheduleBudgetAlertCheck(userId)`. The check of the last write to commit sees every earlier commit, so a check that read before another commit is covered by that write's own check.
  - The gap is `src/server/budgets.server.ts:126`, the C1 defect.
- **Tests (Postgres):**
  - Pass: `4 > two writes that are only over together still send one email (parallel)`. 60 + 60 against a limit of 100, 50 of 50 attempts.
  - Pass: `4 > the first check read before the second write committed; the second write's check catches it`. In this deterministic version the first check saw 1 transaction, the second saw 2, and one email was sent.
  - **Fail:** `4 > a limit raise between the crossing write and its check suppresses the alert (deterministic)` fails with `expected [ 'suppressed' ] to deeply equal [ 'sent' ]`.
  - **Fail:** `4 > a limit raise racing the crossing write's check never loses the alert (parallel)` fails with `alert lost in 46/50 attempts`. That rate shows the window is easy to hit with the fake engine. It does not predict how often this happens in production.
- **Failing scenario:** as in C1.
- **Also, traced only:** a failed send deletes its claim row (`budget-alerts.server.ts:146-148`). A `suppressIfOver` that runs in that gap writes `suppressed`, and the retry never sends.

### A5. Evaluation starts at 23:59:59 on the last day of the month and ends after midnight

- **Verdict:** partly correct. Within one call a single month is used throughout. A retry uses the wrong month.
- **Code that decides it:**
  - `src/server/budget-alerts.server.ts:60` computes `const month = utcMonth(deps.now ?? new Date());` once, before the first await. That month is used for the handled list (`:84`), the engine request (`:88`), the claim (`:127`) and the email (`:142`).
  - The overview computes its month at `budgets.server.ts:247`, and suppression at `:145`.
  - The gap: the hourly sweep, `runBudgetAlertSweep` (`:237-256`), passes no month, so a retry recomputes the month from the clock.
- **Tests (Postgres, fake `Date`, clock moved from 2026-11-30T23:59:59.5Z to 2026-12-01T00:00:01Z during the engine call):**
  - Pass: `5 > the alert check uses November for the request, the ledger row and the email`.
  - Pass: `5 > the overview uses November for the month and the figures`.
  - **Fail:** `5 > an engine-down check at 23:59:59 is retried by the sweep in November` fails with `sweep evaluated 2026-12`.
- **Failing scenario:**
  - A November expense pushes a budget over at 23:59:59 on Nov 30, and the engine is down for that check.
  - **Observed:** the 00:30 sweep evaluates December, and the November email is never sent.
  - **Expected:** a late November email. Design sections 6 and 12 promise a delayed email, not a lost one.
  - A send failure near midnight is lost the same way. The window grows with engine downtime, up to the last hour of each month.

### A6. A category is deleted while a budget on it is being created

- **Verdict:** incorrect. No orphan row is left, but either call can return a 500.
- **Code that decides it:**
  - `src/server/categories.server.ts:10-142`: `deleteCategoryForUser` runs separate autocommit statements, with no transaction and no lock on the user's row.
  - `createBudgetForUser` checks the category and then inserts (`budgets.server.ts:76, 83-94`), inside a transaction that locks the user row. The delete never takes that lock.
  - The foreign key `budgets.category_id → categories.id` (`src/db/schema.ts:259`) prevents orphans and turns the race into error 23503. `categories.functions.ts:225-235` does not catch it.
- **Test:** `6. category deleted while a budget on it is being created > leaves no orphan and neither call throws`. It fails on Postgres (`expected 19 to be +0`) and passes on PGlite. Outcomes over 50 attempts on Postgres:

  | Outcome | Attempts |
  |---|---|
  | Both calls succeed cleanly | 25 |
  | Create returns `not_found` | 6 |
  | Create throws 23503, a 500 to the client | 15 |
  | Delete throws 23503 after the transactions were uncategorized and the rules deleted; the category and the new budget remain | 4 |
  | Orphan budgets | 0 |

- **Failing scenarios:**
  - The create checks the category, the delete removes it, then the create inserts. **Observed:** a 500 from `createBudget`. **Expected:** `not_found`.
  - The delete removes budgets (there are none yet), the create inserts one, then the delete removes the categories. **Observed:** a 500 from `deleteCategory`, with the delete half done. **Expected:** one of the two calls wins cleanly.
  - The leaked SQL error also carries the limit amount (S2).

### A7. A CSV import of 1,000 rows

- **Verdict:** correct. One evaluation per import.
- **Code that decides it:** `src/server/imports.functions.ts:1116`, `if (insertRows.length > 0) scheduleBudgetAlertCheck(userId);`. It runs once, after the batch insert at `:1080` and outside every per-row loop.
- **Test:** `tests/review/import-evaluations.review.ts`, "a 1,000-row CSV import makes one engine call and one alert check". It runs the real `confirmImport` handler with a counting HTTP fake engine.
  - Result: `rows=1000 statements=13 engineCalls=1 alertChecks=1 requestBytes=78057 ledgerRows=1`.
  - The test waits until 1.5 s pass with no new engine call, so a late second check would have been counted.

### A8. The Python service is slow or down

- **Verdict:** partly correct. Transaction writes keep their response time, but budget create and edit wait the full 2 s timeout under a hanging engine.
- **Code that decides it:**
  - `src/server/transactions.functions.ts:306` does not await `scheduleBudgetAlertCheck(userId);`.
  - The engine client timeout is set at `budget-engine.server.ts:14` (`DEFAULT_ENGINE_TIMEOUT_MS = 2000`) and `:123`.
  - `budgets.server.ts:102` and `:126` await `suppressIfOver`, which calls the engine. Design section 6 says "Budget CRUD does not need the engine."
- **Test:** `tests/review/engine-down-latency.review.ts`, with 7 interleaved rounds after a warm-up, through the real handlers on PGlite.
  - Pass: "createTransaction keeps its healthy response time with the engine unreachable or hanging".
  - Pass: "the Budgets overview under a hanging engine waits no longer than the 2 s client timeout".
  - **Fail:** "createBudget and updateBudgetLimit keep their healthy response time under a hanging engine" fails with `expected 2012.5 to be less than 55`.
- **Measurements** (median of 7 runs in ms, range in brackets):

  | Path | Healthy | Unreachable | Hanging |
  |---|---|---|---|
  | createTransaction | 2.9 [1.5–5.1] | 1.1 [0.8–1.4] | 1.0 [0.8–1.7] |
  | Budgets overview | 9.0 [4.6–13.5] | 4.7 [2.9–5.5] | 2004.3 [2002.6–2006.3] |
  | createBudget | 5.0 [2.6–7.4] | 3.2 [2.2–5.8] | 2012.5 [2009.8–2013.4] |
  | updateBudgetLimit | 2.7 [2.0–4.3] | 1.8 [1.2–2.7] | 2009.0 [2004.8–2011.9] |

  - **What limits the hanging numbers:** the 2 s client timeout. Each equals 2,000 ms plus the healthy-path work.
  - **Load:** the machine was shared with other reviewers, at a load average of 4.4 to 5.1.
  - **Page impact:** a hanging engine costs the user 2 s on every Budgets page load, after which the page shows dashes.

### A9. A user with 20,000 transactions in the month

- **Verdict:** partly correct. It runs well inside the timeout, but the request grows linearly with the month's rows, and parsing them limits the engine.
- **Code that decides it:** `src/server/budget-engine.server.ts:181-197` sends every categorized row of the month. The design chose per-transaction rows so all rules live in Python (section 7, confirmed), and section 12 notes that payload size grows with activity.
- **Test:** `tests/review/postgres-scale.review.ts`, "20,000 rows: request bytes, build time, engine time, and the aggregated alternative".
  - Setup: Postgres 17 with 1,000,000 rows in `transactions`. The user has 20,000 rows in the month, 40 categories and 20 budgets. It used the real engine.
- **Measurements** (9 warm runs, median, range in brackets):

  | What | Result |
  |---|---|
  | Request size | 1,277,565 bytes, about 64 B per row (2,000 of the 20,000 rows are income) |
  | App side: building the request (3 queries) | 21.2 ms [20.4–27.3] |
  | Engine round trip | 22.4 ms [16.7–42.8] |
  | Aggregated request: one summed expense row per category | 36 rows, 4,899 bytes. SQL 4.7 ms, engine 0.9 ms. Identical results, and it fits contract v1 unchanged |

  - **What limits the engine:** a Python profile shows Pydantic parsing at 17.7 ms against 1.5 ms for the evaluation itself. Parsing the rows, not the rules, is the cost.
  - **Cost of aggregating:** the "only spending counts" rule would move into SQL.

### A10. The Budgets page and each evaluation: no query per budget or per category, and the month query uses `transactions_user_date_idx`

- **Verdict:** partly correct. The overview and a check with nothing to notify run a constant number of statements. The first check after budgets cross runs 2 statements per crossing budget. The month query uses the index.
- **Code that decides it:**
  - The overview is one budgets-categories join (`budgets.server.ts:249-266`) plus 3 queries in `buildEngineRequest` (`budget-engine.server.ts:160-197`).
  - A check runs 5 statements (`budget-alerts.server.ts:69-90`).
  - When budgets notify, the loop at `:119-159` adds one claim insert and one category-name lookup (`:174-189`) per budget, then awaits each send in turn.
- **Test:** `tests/review/sql-per-request.review.ts`, which records every statement drizzle sends.
  - Pass: "the overview runs the same number of statements for 1, 5 and 20 budgets".
  - Pass: "an alert check with nothing to notify runs the same number of statements for 1, 5 and 20 budgets".
  - **Fail:** "an alert check where every budget crosses runs the same number of statements for 1, 5 and 20 budgets" fails with `expected 3 to be 1`.
  - Pass: the PGlite EXPLAIN test, and `postgres-scale.review.ts` "EXPLAIN the month query on Postgres uses transactions_user_date_idx".
- **Statements per call:**

  | Budgets | Overview | Check, nothing to notify | Check, all cross |
  |---|---|---|---|
  | 1 | 4 | 5 | 8 |
  | 5 | 4 | 5 | 16 |
  | 20 | 4 | 5 | 46 |

  This happens at most once per budget per month, because the ledger then filters those budgets out.
- **Plans:**
  - **PGlite**, 200,000 rows: `Bitmap Index Scan on transactions_user_date_idx`, 0.8 ms.
  - **Postgres 17**, 1,000,000 rows with 20,000 for the user in the month: `Bitmap Index Scan on transactions_user_date_idx (actual rows=20000)`. Execution took 13.7 ms, of which the `date, id` sort took about 10.7 ms. The index covers neither the sort nor the selected columns.

### A11. The Python service as a single process with no retry

- **Verdict:** partly correct. A failed call degrades cleanly and never fails a write. But throughput is one core, an overload fails every queued call at once, and a hanging engine stretches the sweep while the sweep reports no failures.
- **What the app does on a failed call:** `evaluateBudgets` returns `{ ok: false }`, never throws, and is never retried (`budget-engine.server.ts:110-137`).
  - **Overview:** returns limits with null figures and `engineAvailable: false` (`budgets.server.ts:269-294`).
  - **Alert check:** logs and returns without claiming anything (`budget-alerts.server.ts:98-101`).
  - **Sweep:** checks users one at a time. An engine-unavailable result is not an exception, so `summary.failed` stays 0 (`:257-258`). The hourly timer has no guard against a sweep still running (`maintenance.server.ts:24-34`).
- **Service concurrency:** `__main__.py:19` starts one uvicorn process with no workers. `app.py:70-88` parses and evaluates synchronously inside an `async def` handler, so one request computes at a time.
- **Tests:**
  - `tests/review/engine-throughput.review.ts` measures and does not assert a limit.
  - `tests/review/sweep-hanging-engine.review.ts` gave `sweep users=5 ms=10038 summary={"users":5,"failed":0,"claimed":0,"sent":0}`.
- **Measurements** (real engine, 3 trials per N, median trial):

  | Request | N concurrent | OK | Wall time | OK per s |
  |---|---|---|---|---|
  | 300 rows (21 KB) | 8 | 8/8 | 5 ms | 1,611 |
  | 300 rows | 128 | 128/128 | 82 ms | 1,559 |
  | 20,000 rows (1.28 MB) | 8 | 8/8 | 165 ms | 48 |
  | 20,000 rows | 32 | 32/32 | 658 ms | 49 |
  | 20,000 rows | 128 | **1/128** | 2,195 ms | 0.5 |

  - **What limits throughput:** the engine's CPU sat at 99.6–100% of one core, and wall time grows linearly at the single-request cost.
  - **The overload cliff at N=128:** all 128 responses left together at about 2.61 s. The bodies are read interleaved, then parsed back to back, so the whole queue passes the client's 2 s abort at once. The engine keeps parsing calls the client has already abandoned.
  - **Sweep:** with a hanging engine, each user costs 2 s, so about 1,800 budget users fill the hour and the next sweep starts on top of the last.

### How to rerun the architecture tests

The tests are in `tests/review/`, merged into `main` from the branch `review/races-bottlenecks`. They are named `*.review.ts`, which the main Vitest pattern does not match, so `pnpm run test` and the factory gate skip them. Tests that show a defect still fail when run with the configs below.

- **Race tests (A1 to A6)** use `scripts/review/vitest.races.config.ts`, `tests/review/races.review.ts` and `tests/review/pg-setup.ts`.

  ```sh
  docker run -d --rm --name proxet-review-pg -e POSTGRES_PASSWORD=review -p 127.0.0.1:55433:5432 postgres:17-alpine
  REVIEW_DB=pg REVIEW_DATABASE_URL=postgres://postgres:review@127.0.0.1:55433/postgres \
    mise exec node@22 -- pnpm exec vitest run --config scripts/review/vitest.races.config.ts
  ```

  Without `REVIEW_DB`, the same tests run on PGlite. The last run gave 4 failed and 7 passed on Postgres, and 3 failed and 8 passed on PGlite.

- **Bottleneck tests (A7 to A11)** use `scripts/review/vitest.config.ts` and `tests/review/*.review.ts` (all but `races.review.ts`). That config leaves out the TanStack Start compiler, so the real server-function handlers run in tests.

  ```sh
  mise exec node@22 -- pnpm exec vitest run --config scripts/review/vitest.config.ts tests/review/<file>
  ```

  - The fake-engine tests need port 8094 free.
  - The Postgres and throughput tests need `REVIEW_PG_URL` and `REVIEW_ENGINE_URL` set, and are skipped otherwise.
  - The last run gave 2 failed (A8 and A10, as intended), 11 passed and 3 skipped. The skipped tests passed with both variables set.
