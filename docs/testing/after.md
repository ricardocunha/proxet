# Test run after budgets

This is the final test pass on `main` after the budgets feature and the six fix-first issues (#9 to #14). It is compared against [`baseline.md`](baseline.md), the run on the untouched starter at `fa3bcea`.

- **Date:** 2026-12-06
- **Commit:** `040403b`
- **Machine:** macOS, time zone UTC-3. Load average 4.7 to 16.5 during the run, mostly from a VM outside this project.
- **Result:**
  - **Pass:** `TZ=UTC pnpm run check`, ruff and pytest.
  - **Fail:** mypy is not set up in the engine.
  - **Fail:** a fresh clone that follows only `README.md` cannot serve the app. See [Fresh clone from the README](#fresh-clone-from-the-readme).
  - None of the failures comes from the budgets work.

## Versions

| Tool | Version |
| --- | --- |
| Node | v25.2.1 (baseline: v22.23.5) |
| pnpm | 10.33.0 |
| TypeScript (tsgo) | 7.0.0-dev.20260503.1 |
| oxlint | 1.62.0 |
| Vitest | 4.1.5 |
| Playwright | 1.59.1 |
| Vite | 8.0.10 |
| PGlite | 0.5.4 |
| uv | 0.9.18 |
| Python (engine venv) | 3.12.12 |
| ruff | 0.17.6 |
| pytest | 9.2.0 |
| FastAPI | 0.165.1 |
| Pydantic | 2.14.4 |
| Hypothesis | 6.170.28 |

## Step 1: clean main

| Command | Result |
| --- | --- |
| `git worktree list` | one entry, `/Users/ricardocunha/dev/ai/proxet 040403b [main]` |
| `lsof -nP -iTCP:3000 -sTCP:LISTEN` | no output, so nothing listens on port 3000 |

## Step 2: checks

| Command (cwd) | Exit | Result |
| --- | --- | --- |
| `TZ=UTC pnpm run check` (repo root) | 0 | Typecheck clean. Lint: 0 warnings, 0 errors. Vitest: 443 passed in 38 files. Playwright: 165 passed, 0 failed, 0 flaky, 0 skipped (47.3 s). Wall time 70 s. |
| `uv run ruff check .` (`services/budget-engine`) | 0 | `All checks passed!` |
| `uv run ruff format --check .` (`services/budget-engine`) | 0 | `20 files already formatted` |
| `uv run mypy .` (`services/budget-engine`) | 2 | `error: Failed to spawn: mypy`. mypy is not in `pyproject.toml`, `uv.lock` or any script. |
| `uv run pytest -q` (`services/budget-engine`) | 0 | `142 passed in 2.81s` |

The check ran with `TZ=UTC`. Without it, `tests/e2e/transactions-list.spec.ts:80` fails on this machine. That is the starter's known time-zone bug from the baseline (`formatTxDate` formats a UTC midnight in local time).

The clone run in step 4 shows that this test is the only difference. Without `TZ=UTC` it gives 164 passed and 1 failed, with the same error as the baseline. With `TZ=UTC` all 165 pass, which confirms the baseline's guess that the test passes in UTC.

To get the title list, the runners were run once more with JSON output:
- `pnpm exec vitest run --reporter=json`
- `PLAYWRIGHT_JSON_OUTPUT_NAME=playwright.json pnpm exec playwright test --reporter=list,json`

Their counts match the `check` run.

## Step 3: comparison with the baseline

### Counts

| Layer | Baseline (`fa3bcea`) | After (`040403b`) |
| --- | --- | --- |
| Typecheck | clean | clean |
| Lint | 0 warnings, 0 errors | 0 warnings, 0 errors |
| Vitest | 199 passed in 23 files | 443 passed in 38 files |
| Playwright | 149 passed, 1 failed (time zone) | 165 passed (with `TZ=UTC`) |
| pytest (engine) | none (no engine) | 142 passed |
| ruff | none | clean |
| mypy | none | not configured |

The 443 Vitest tests break down as follows:
- 199 from the baseline;
- 5 new tests added to existing files: `authorization`, `billing`, `compliance` and `env`;
- 239 tests in 15 new files.

### Baseline titles

A script matched every test title listed in `baseline.md` against the JSON reports, using file and full title.

| Runner | Baseline titles | Missing or renamed | No longer passing | Now skipped |
| --- | --- | --- | --- | --- |
| Vitest | 199 | 0 | 0 | 0 |
| Playwright | 150 | 0 | 0 | 0 |

Every baseline title still exists and passes. The script was first run against four inputs with a planted fault: a renamed title, a removed title, a failing test and a skipped test. It reported each one, so the zero counts above mean something.

## New tests by layer

### Vitest: 15 new files, 239 tests

| File | Tests |
| --- | --- |
| `tests/budgets.test.ts` | 51 |
| `tests/budget-id-validation.test.ts` | 45 |
| `tests/budget-limit.test.ts` | 34 |
| `tests/budget-alerts.test.ts` | 26 |
| `tests/budget-alert-triggers.test.ts` | 24 |
| `tests/categories-delete.test.ts` | 14 |
| `tests/budget-engine-contract.test.ts` | 13 |
| `tests/budget-engine-client.test.ts` | 11 |
| `tests/budgets-schema.test.ts` | 4 |
| `tests/unit/budgets-table.test.tsx` | 4 |
| `tests/budget-notifications-schema.test.ts` | 3 |
| `tests/budgets-category-gone.test.ts` | 3 |
| `tests/logger-redaction.test.ts` | 3 |
| `tests/privacy-text.test.ts` | 3 |
| `tests/export-description.test.ts` | 1 |

### Playwright: 1 new file, 15 tests

- `tests/e2e/budgets.spec.ts` (15)

### pytest (budget engine): 142 tests

There are 10 test modules under `services/budget-engine/tests/`:
- `test_app.py`, `test_contract.py`, `test_engine.py`, `test_logging.py`, `test_main.py`;
- `test_properties.py` (Hypothesis), `test_purity.py`, `test_scaling.py`, `test_validation.py`, `test_wiring.py`.

The same folder also holds helper modules: `builders.py`, `design_example.py` and `paths.py`.

### Review probes, not run by `check`

The 7 files `tests/review/*.review.ts` and their 4 helpers are the probes from [`docs/review/final-review.md`](../review/final-review.md). The main Vitest pattern (`*.test.ts`, `*.spec.ts`) skips them on purpose. They run with `scripts/review/vitest.config.ts`, and some need a real Postgres. They are not counted above.

## Step 4: fresh clone from the README

The repo was cloned into an empty temp folder (`git clone https://github.com/ricardocunha/proxet.git`) and set up by following only `README.md`.

| README step | Command | Result |
| --- | --- | --- |
| Requirements | `corepack enable` | **Not runnable.** corepack is not on this machine. pnpm 10.33.0 was already installed. |
| Install | `pnpm install` | OK, 8.2 s. Runs `i18n:compile` as part of postinstall. |
| Browsers | `pnpm exec playwright install chromium` | OK |
| Start the app | `pnpm run dev` | **Fails.** Vite prints `ready`, but `/`, `/health` and `/budgets` all return HTTP 500, on both `127.0.0.1:3000` and `localhost:3000`. The server log shows `ENOENT: no such file or directory, mkdir '<clone>/data/pg'`. |
| Start the engine | `pnpm run engine` | OK. It creates `services/budget-engine/.venv`, and `curl http://127.0.0.1:8001/health` returns `200 {"status":"ok"}`. |
| Engine checks | `pnpm run test:py` | OK: ruff clean, 20 files formatted, `142 passed in 3.23s`. |
| All checks | `pnpm run check` | **Exit 1.** 164 passed, 1 failed: `transactions-list.spec.ts:80`, the starter's time-zone bug. |

### What the README does not say

These are listed as findings. No starter code or README was changed in this pass.

1. **`data/` must exist before `pnpm run dev`.**
   - `src/db/index.ts` opens PGlite at `./data/pg` when `TEST_MODE` is not set, and PGlite does not create the parent folder.
   - git tracks nothing under `data/`, so a fresh clone has no such folder and every route returns 500.
   - This already happens at the starter commit `fa3bcea`.
   - Every automated check runs with `TEST_MODE=1` and an in-memory database, so none of them catches it.
   - Fix: `mkdir -p data` in the README, a tracked `data/.gitkeep`, or `mkdirSync(..., { recursive: true })` before opening the database.
2. **`pnpm run check` needs `TZ=UTC` on machines west of UTC.** Otherwise the starter's date test fails.
3. **`corepack enable` is the only way the README gives to get pnpm.** The README offers no fallback when corepack is missing, which it is in Node 25 builds that leave it out.
4. **No Node version is pinned.** The repo has no `.nvmrc`, `.node-version`, `.tool-versions` or tracked `mise.toml`. The README says "Node.js 22+". The baseline ran on v22.23.5 and this run on v25.2.1.
5. **Every pnpm command prints a warning:** `The "pnpm" field in package.json is no longer read by pnpm ... "pnpm.onlyBuiltDependencies"`. It is harmless, but it hints that build scripts which were meant to be allowed may not run.
6. **`pnpm run test:py` is not explained.** The README doesn't say it runs ruff and pytest, and the engine has no type checker (see mypy above).
7. **Port needs are stated only for `check`.** `dev` and `engine` also take fixed ports, 3000 and 8001, and fail if something already uses them.
8. **The first `pnpm run engine` creates a virtualenv** under `services/budget-engine/.venv` without saying so.
9. **The review probes in `tests/review/*.review.ts` are not mentioned,** nor how to run them.

## Known gaps carried forward

These come from [`docs/review/final-review.md`](../review/final-review.md) and stay open:
- **Request size (S6, S7):** request bodies have no size limit.
- **Logged parameters (rest of S2):** database errors other than a bad budget id still log query parameters.
- **Limit hint:** the limit field could say which format it accepts.
- **Narrow screens:** "Sign out" wraps onto two lines at a 390 px viewport.
- **Engine type checking:** the engine has no type checker (mypy or similar).
