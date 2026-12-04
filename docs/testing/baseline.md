# Test baseline before budgets

This is the result of `pnpm run check` on the untouched starter code. It is the reference for "must not break existing functionality" in `TASK.md`.

- **Date:** 2026-12-04
- **Commit:** `fa3bcea` (starter import `c272a40`, an architecture doc, and the starter's ignore rules; no starter code changed)
- **Node:** v22.23.5
- **pnpm:** 10.33.0
- **Machine:** macOS, time zone UTC-3
- **Result:** `pnpm run check` exited 1. One Playwright test fails on this machine. Everything else passes.
- **Wall time:** 67 seconds for the whole check, measured with `date +%s` before and after

## Commands

```sh
pnpm install
pnpm exec playwright install chromium
PLAYWRIGHT_HTML_OPEN=never PLAYWRIGHT_JSON_OUTPUT_NAME=playwright.json pnpm run check --reporter=list,json
pnpm exec vitest run --reporter=json --outputFile=vitest.json
```

pnpm appends `--reporter=list,json` to the last step of `check` only, which is `playwright test`. The flag changes the report format and nothing else. The fourth command is a second unit-test run, used only to get JSON for the title list. Its counts match the unit-test step of `check`.

## Counts

| Step | Passed | Failed | Skipped | Notes |
| --- | --- | --- | --- | --- |
| `typecheck` | yes | | | `i18n:compile`, then `tsgo --noEmit` |
| `lint` | yes | | | `oxlint`: 0 warnings, 0 errors |
| `vitest run` | 199 | 0 | 0 | 199 tests in 23 files |
| `playwright test` | 149 | 1 | 0 | 150 tests, 0 flaky, 45.7 s |

The counts come from the runners' JSON output: `numPassedTests`, `numFailedTests`, and `numPendingTests` for Vitest, and `stats` for Playwright.

## Known failure in the starter

`tests/e2e/transactions-list.spec.ts:80`, "Transaction List Page › table displays transactions with correct columns".

```
Error: expect(locator).toBeVisible() failed
Locator: getByRole('table').getByText('Jan 15, 2025')
Error: element(s) not found
```

The test enters the date `2025-01-15`. The page shows `Jan 14, 2025`. `formatTxDate` in `src/routes/_authed/transactions.tsx:708` builds `new Date(iso + "Z")` and formats it with `toLocaleDateString`, which uses local time. On a machine west of UTC, midnight UTC is the previous local day. The test was not rerun with `TZ=UTC`, so "passes in UTC" is an inference.

The failure exists before any budgets work. A budgets change must not add a second failure.

`vitest run` also prints `ReferenceError: module is not defined` from `react/index.js` before the run starts. No test fails because of it.

## Vitest test titles

199 tests. Status is from the JSON reporter.


### `tests/ai-client.test.ts`

- passed: ai client (callAI) parses a valid response and writes one ai_usage row
- passed: ai client (callAI) retries once on malformed JSON and sums tokens into a single usage row
- passed: ai client (callAI) fails (and still meters) when the retry is also malformed
- passed: ai client (callAI) captures OpenRouter cost as micro-USD and requests usage accounting
- passed: ai client (callAI) fake mode records a zero-cost usage row without calling fetch

### `tests/ai-usage.test.ts`

- passed: ai usage metering and quotas monthStart and dayStart compute UTC boundaries
- passed: ai usage metering and quotas recordAiUsage writes a row and getMonthlyScanCount counts only this month's scans
- passed: ai usage metering and quotas getMonthlyUsageSummary reports used scans and the configured limit
- passed: ai usage metering and quotas checkScanAllowed blocks with ai_quota_exceeded once the monthly quota is used
- passed: ai usage metering and quotas last month's scans do not count toward this month's quota
- passed: ai usage metering and quotas checkSpendCap blocks once today's global spend reaches the cap and sums only today
- passed: ai usage metering and quotas checkSpendCap allows everything when no cap is configured

### `tests/analytics-server.test.ts`

- passed: analytics server functions getSpendingSankeyInternal returns nodes and links
- passed: analytics server functions getDashboardSummaryInternal returns summary data
- passed: analytics server functions getSpendingSankeyInternal builds correct flow for top-level category with no subcategories
- passed: analytics server functions getSpendingSankeyInternal correctly shows spending by subcategory when transactions are categorized to subcategories
- passed: analytics server functions getSpendingSankeyInternal uses receipt items for subcategory breakdown when receipt exists
- passed: analytics server functions getSpendingSankeyInternal falls back to parent category for receipt items without subcategory
- passed: analytics server functions getSpendingSankeyInternal falls back to 'Other' for transactions without any category
- passed: analytics server functions getSpendingSankeyInternal correctly aggregates spending across multiple accounts
- passed: analytics server functions getSpendingSankeyInternal handles receipts with some items categorized and some not
- passed: analytics server functions getSpendingSankeyInternal handles receipt items whose sum differs from transaction amount
- passed: analytics server functions getSpendingSankeyInternal aggregates receipt item subcategories with direct subcategory transactions
- passed: analytics server functions getSpendingSankeyInternal respects date range filters
- passed: analytics server functions getSpendingSankeyInternal respects account filter
- passed: analytics server functions getDashboardSummaryInternal returns correct top categories
- passed: analytics server functions getDashboardSummaryInternal returns zeros for empty data

### `tests/auth-tokens.test.ts`

- passed: auth tokens stores only the SHA-256 hash of the raw token
- passed: auth tokens consumes a valid token exactly once
- passed: auth tokens rejects the wrong type, expired tokens, and unknown tokens
- passed: auth tokens invalidates earlier tokens of the same type when reissuing

### `tests/authorization.test.ts`

- passed: cross-tenant authorization owner sees their own row for every entity type
- passed: cross-tenant authorization another user's rows are indistinguishable from missing
- passed: receipt image path traversal guard rejects storage keys that escape the storage root

### `tests/billing.test.ts`

- passed: billing entitlements and webhook processing maps plans to entitlements: free is limited, pro is not
- passed: billing entitlements and webhook processing derives the effective plan from the mirrored Stripe status
- passed: billing entitlements and webhook processing blocks account creation at the free limit and never for pro
- passed: billing entitlements and webhook processing scan quota and usage summary follow the plan
- passed: billing entitlements and webhook processing checkout.session.completed activates the pro plan for the referenced user
- passed: billing entitlements and webhook processing replayed and duplicated webhook deliveries are no-ops
- passed: billing entitlements and webhook processing mirrors subscription updates, payment failure grace, and final cancellation
- passed: billing entitlements and webhook processing ignores unhandled event types and flags unattributable ones
- passed: stripe webhook signature verification accepts a correctly signed payload and rejects everything else
- passed: stripe webhook signature verification rejects signatures outside the timestamp tolerance
- passed: stripe webhook signature verification encodes nested params in Stripe's form style

### `tests/compliance.test.ts`

- passed: compliance: CSV writer quotes every field and escapes embedded quotes
- passed: compliance: data export builds a zip with export.json, CSVs, and receipt images
- passed: compliance: account hard delete removes every row and the stored receipt images
- passed: compliance: retention and grace-period sweep purges ai_raw_response older than 90 days but keeps fresh ones
- passed: compliance: retention and grace-period sweep hard-deletes only accounts whose grace period has elapsed

### `tests/db-migrate.test.ts`

- passed: startup migrations applies all migrations to an empty database and is idempotent
- passed: startup migrations assertSchemaUpToDate throws when migrations are missing

### `tests/env.test.ts`

- passed: env validation production fails closed without a real SESSION_SECRET
- passed: env validation production boots with a strong secret
- passed: env validation production fails closed without email configuration
- passed: env validation selects the email provider by mode
- passed: env validation development falls back to the dev secret
- passed: env validation exposes AI config and test mode
- passed: env validation selects the AI provider explicitly or by inference
- passed: env validation validates AI quota and spend cap config
- passed: env validation validates observability config
- passed: env validation validates billing config

### `tests/health.test.ts`

- passed: readiness check reports ready against a reachable, migrated database
- passed: readiness check reports not ready when the schema is behind the journal
- passed: readiness check reports not ready when the database query fails

### `tests/http-security.test.ts`

- passed: http security securityHeaders sets the standard set with prod-only HSTS
- passed: http security rejects provably cross-site state-changing requests
- passed: http security allows same-origin, safe-method, and non-browser requests

### `tests/money.test.ts`

- passed: money parseAmountToMinor parses decimal strings to minor units
- passed: money parseAmountToMinor handles European formats and currency symbols
- passed: money parseAmountToMinor rejects invalid input and rounds extra digits
- passed: money formatMinor matches legacy toFixed(2) output
- passed: money formatMoney appends the currency code
- passed: money decimalToMinor converts decimals with explicit rounding
- passed: money minorToInputValue is the display-only inverse of parseAmountToMinor
- passed: money rowHash output is unchanged from the float era (dedup stability)
- passed: money normalizeAmountMinor delegates to the shared parser
- passed: money grep gate: no float money columns or float formatting in app code

### `tests/rate-limit.test.ts`

- passed: rate limiting sliding window blocks after the limit and recovers when it slides
- passed: rate limiting locks out after 5 failures with exponential backoff, cleared on success
- passed: password policy rejects short, common, and username-equal passwords

### `tests/request-context.test.ts`

- passed: request context binds requestId and userId to loggers inside the context
- passed: request context has no bindings and no context outside a request

### `tests/seed.test.ts`

- passed: category seeding inserts all 8 top-level categories
- passed: category seeding inserts 26 sub-categories with correct parent references
- passed: category seeding sets sort_order in insertion order per level
- passed: category seeding assigns hex colors to all categories
- passed: category seeding generates UUIDs for all category ids
- passed: category seeding is idempotent — does not duplicate on second call for same user

### `tests/session.spec.ts`

- passed: getSessionCookieConfig keeps cookies insecure for plain HTTP requests
- passed: getSessionCookieConfig keeps cookies secure for proxied HTTPS requests

### `tests/unit/badge.test.tsx`

- passed: Badge component renders a span element by default
- passed: Badge component renders with default variant
- passed: Badge component renders with secondary variant
- passed: Badge component renders with destructive variant
- passed: Badge component renders with outline variant
- passed: Badge component renders with ghost variant
- passed: Badge component renders with link variant
- passed: Badge component applies custom className
- passed: Badge component passes through data-slot attribute
- passed: Badge component passes through additional props
- passed: Badge component renders children correctly
- passed: badgeVariants returns base cva classes
- passed: badgeVariants returns default variant classes
- passed: badgeVariants returns destructive variant classes
- passed: badgeVariants returns outline variant classes
- passed: badgeVariants merges custom className with variant classes

### `tests/unit/button.test.tsx`

- passed: Button component renders a button element by default
- passed: Button component renders with default variant (default)
- passed: Button component renders with destructive variant
- passed: Button component renders with outline variant
- passed: Button component renders with secondary variant
- passed: Button component renders with ghost variant
- passed: Button component renders with link variant
- passed: Button component renders with default size
- passed: Button component renders with xs size
- passed: Button component renders with sm size
- passed: Button component renders with lg size
- passed: Button component renders with icon size
- passed: Button component renders with icon-xs size
- passed: Button component renders with icon-sm size
- passed: Button component renders with icon-lg size
- passed: Button component applies custom className
- passed: Button component passes through data-slot attribute
- passed: Button component passes through additional props
- passed: Button component renders children correctly
- passed: buttonVariants returns base cva classes
- passed: buttonVariants returns destructive variant classes
- passed: buttonVariants returns outline variant classes
- passed: buttonVariants returns icon size classes
- passed: buttonVariants merges custom className with variant classes

### `tests/unit/form-inputs.test.tsx`

- passed: Input component renders an input element
- passed: Input component renders with type email
- passed: Input component passes through placeholder prop
- passed: Input component passes through value prop
- passed: Input component applies custom className
- passed: Input component passes through data-slot attribute
- passed: Input component passes through disabled prop
- passed: Input component passes through additional props
- passed: Input component renders with id prop
- passed: Label component renders a label element
- passed: Label component passes through htmlFor prop
- passed: Label component applies custom className
- passed: Label component passes through data-slot attribute
- passed: Label component passes through additional props

### `tests/unit/select.test.tsx`

- passed: Select component exposes the combobox role
- passed: Select component renders its items as selectable options
- passed: Select component reports the chosen value to onChange
- passed: Select component honours the disabled prop
- passed: Select component groups items under a labelled optgroup
- passed: Select component applies custom className alongside the shared styling

### `tests/unit/table.test.tsx`

- passed: Table component renders a table container div
- passed: Table component renders a table element
- passed: Table component passes through data-slot attribute
- passed: Table component applies custom className
- passed: Table component passes through additional props
- passed: Table component renders children inside the table
- passed: TableHeader component renders a thead element
- passed: TableHeader component passes through data-slot attribute
- passed: TableHeader component applies custom className
- passed: TableBody component renders a tbody element
- passed: TableBody component passes through data-slot attribute
- passed: TableBody component applies custom className
- passed: TableFooter component renders a tfoot element
- passed: TableFooter component passes through data-slot attribute
- passed: TableFooter component applies custom className
- passed: TableRow component renders a tr element
- passed: TableRow component passes through data-slot attribute
- passed: TableRow component applies custom className
- passed: TableHead component renders a th element
- passed: TableHead component passes through data-slot attribute
- passed: TableHead component applies custom className
- passed: TableCell component renders a td element
- passed: TableCell component passes through data-slot attribute
- passed: TableCell component applies custom className
- passed: TableCaption component renders a caption element
- passed: TableCaption component passes through data-slot attribute
- passed: TableCaption component applies custom className
- passed: Table integration renders a complete table structure

### `tests/unit/utils.test.ts`

- passed: cn utility merges class names using clsx and tailwind-merge
- passed: cn utility handles conditional class values — truthy
- passed: cn utility handles conditional class values — falsy
- passed: cn utility resolves conflicts — later class wins for same tailwind utility
- passed: cn utility resolves conflicts — tailwind-merge handles shorthands
- passed: cn utility handles arrays of class inputs
- passed: cn utility handles mixed inputs — strings, arrays, and objects
- passed: cn utility handles empty inputs gracefully
- passed: cn utility preserves non-conflicting classes
- passed: cn utility handles tailwind merge groups correctly
- passed: cn utility overrides with data attributes and aria classes
- passed: cn utility handles dark mode variants
- passed: cn utility handles responsive variants

### `tests/upload-validation.test.ts`

- passed: upload validation sniffImageExt accepts JPEG, PNG, and WebP magic bytes
- passed: upload validation sniffImageExt rejects non-image and lookalike content
- passed: upload validation validateReceiptImage enforces the size cap
- passed: upload validation base64LengthLimit matches decoded size
- passed: metadata stripping strips JPEG APP1/COM segments but keeps APP0 and image data
- passed: metadata stripping strips PNG eXIf and text chunks but keeps IHDR/IDAT/IEND
- passed: metadata stripping strips WebP EXIF/XMP chunks, clears VP8X flags, and patches the RIFF size

## Playwright test titles

150 tests. Status is `expected` for a pass and `unexpected` for a failure.


### `tests/e2e/account-lifecycle.spec.ts`

- expected: [chromium] Account Lifecycle › signup sends verification email and the link verifies the account (line 50)
- expected: [chromium] Account Lifecycle › a verification link cannot be used twice (line 80)
- expected: [chromium] Account Lifecycle › resend verification sends a fresh email (line 104)
- expected: [chromium] Account Lifecycle › verified users do not see the verification banner (line 116)
- expected: [chromium] Account Lifecycle › password reset works end-to-end and signs out old sessions (line 126)
- expected: [chromium] Account Lifecycle › forgot password shows identical copy for unknown emails (line 185)
- expected: [chromium] Account Lifecycle › log out everywhere signs out all devices (line 198)

### `tests/e2e/ai-quota.spec.ts`

- expected: [chromium] AI scan quota › shows the monthly usage counter and increments it after a scan (line 23)
- expected: [chromium] AI scan quota › blocks scanning with a friendly error once the quota is exhausted (line 42)
- expected: [chromium] AI scan quota › one user's exhausted quota does not affect another user (line 64)

### `tests/e2e/auth.spec.ts`

- expected: [chromium] Auth Flow › shows login page when users exist (line 9)
- expected: [chromium] Auth Flow › login with valid credentials succeeds (line 17)
- expected: [chromium] Auth Flow › login with email succeeds (line 29)
- expected: [chromium] Auth Flow › login with invalid credentials shows error (line 38)
- expected: [chromium] Auth Flow › login with non-existent user shows same error (line 54)
- expected: [chromium] Auth Flow › repeated login failures lock the account (line 66)
- expected: [chromium] Auth Flow › dashboard shows header with username and sign out (line 87)
- expected: [chromium] Auth Flow › logout redirects to login (line 103)
- expected: [chromium] Auth Flow › redirects unauthenticated users from dashboard (line 114)

### `tests/e2e/billing.spec.ts`

- expected: [chromium] billing page › shows the free plan with usage and no upgrade button when billing is unconfigured (line 14)
- expected: [chromium] billing page › shows the pro plan and raised limits after an upgrade (line 34)
- expected: [chromium] billing page › keeps pro entitlements with a warning while payment is past due (line 57)
- expected: [chromium] billing page › downgrades to free once the subscription is canceled (line 67)
- expected: [chromium] billing page › is reachable from the sidebar (line 76)
- expected: [chromium] account limit gating › free users can hold 2 accounts and are blocked with an upgrade hint on the third (line 95)
- expected: [chromium] account limit gating › pro users can create accounts beyond the free limit (line 113)
- expected: [chromium] stripe webhook endpoint › returns 404 when billing is not configured (line 129)

### `tests/e2e/categories.spec.ts`

- expected: [chromium] Categories CRUD › creates a new top-level category (line 10)
- expected: [chromium] Categories CRUD › creates a sub-category under an existing parent (line 26)
- expected: [chromium] Categories CRUD › shows validation error when name is empty (line 44)
- expected: [chromium] Categories CRUD › edits an existing category (line 55)
- expected: [chromium] Categories CRUD › changes a category's parent (line 73)
- expected: [chromium] Categories CRUD › deletes a category with no children (line 92)
- expected: [chromium] Categories CRUD › reassigns transactions when deleting a category in use (line 111)
- expected: [chromium] Categories CRUD › cascades delete to child categories when deleting parent (line 202)

### `tests/e2e/compliance.spec.ts`

- expected: [chromium] Data export › downloads a zip containing the user's data (line 39)
- expected: [chromium] Data export › rejects unauthenticated export requests (line 65)
- expected: [chromium] Account deletion › rejects deletion request with a wrong password (line 76)
- expected: [chromium] Account deletion › requests deletion, emails the user, and can be canceled (line 88)
- expected: [chromium] Account deletion › hard-deletes the account once the grace period elapses (line 112)
- expected: [chromium] Legal pages › privacy, terms, and security pages render without a session (line 143)
- expected: [chromium] Legal pages › signup page links to terms and privacy (line 167)

### `tests/e2e/health.spec.ts`

- expected: [chromium] GET /health reports the process is alive (line 7)
- expected: [chromium] GET /health/ready reports database and migrations ok (line 14)

### `tests/e2e/import-ai-fallback.spec.ts`

- expected: [chromium] AI Fallback Categorization › AI fills in categories that no rule matched (line 59)
- expected: [chromium] AI Fallback Categorization › AI suggestion creates a persistent rule (line 83)
- expected: [chromium] AI Fallback Categorization › Subsequent identical rows match the new rule, not the AI (line 105)

### `tests/e2e/import-autocat.spec.ts`

- expected: [chromium] Import auto-categorization › default rules categorize matching merchants on import (line 47)
- expected: [chromium] Import auto-categorization › unmatched rows are categorized by AI fallback and visible via the filter (line 69)
- expected: [chromium] Import auto-categorization › priority order is respected — higher-priority rule wins (line 93)

### `tests/e2e/import-dedup.spec.ts`

- expected: [chromium] CSV import duplicate detection › re-importing the same file imports zero new rows (line 60)
- expected: [chromium] CSV import duplicate detection › partial overlap imports only the new rows (line 85)
- expected: [chromium] CSV import duplicate detection › same row in a different account is not a duplicate (line 106)
- expected: [chromium] CSV import duplicate detection › preview marks duplicates before confirm (line 125)

### `tests/e2e/import-generic.spec.ts`

- expected: [chromium] Generic CSV import › import page is reachable from the sidebar (line 33)
- expected: [chromium] Generic CSV import › imports a generic CSV end-to-end (line 41)
- expected: [chromium] Generic CSV import › preview reflects the chosen column mapping (line 88)
- expected: [chromium] Generic CSV import › required-field validation blocks confirm (line 121)
- expected: [chromium] Generic CSV import › imported transactions carry source = csv_import (line 135)
- expected: [chromium] Generic CSV import › inline-create a new account during import (line 155)

### `tests/e2e/import-history.spec.ts`

- expected: [chromium] CSV import history & undo › history lists imports in newest-first order (line 45)
- expected: [chromium] CSV import history & undo › undoing an import removes its transactions (line 72)
- expected: [chromium] CSV import history & undo › undo confirmation can be cancelled (line 109)
- expected: [chromium] CSV import history & undo › re-importing after undo is not blocked by stale dedup (line 129)

### `tests/e2e/import-limits.spec.ts`

- expected: [chromium] Import upload limits › rejects a CSV with too many rows (line 12)
- expected: [chromium] Import upload limits › rejects an oversized import file (line 28)

### `tests/e2e/import-pko.spec.ts`

- expected: [chromium] PKO BP CSV import › pko file is auto-detected and skips column mapping (line 33)
- expected: [chromium] PKO BP CSV import › pko rows are parsed with cleaned descriptions (line 52)
- expected: [chromium] PKO BP CSV import › windows-1250 polish characters render without mojibake (line 83)
- expected: [chromium] PKO BP CSV import › user can fall back to generic mapping (line 105)

### `tests/e2e/import-rules.spec.ts`

- expected: [chromium] Categorization rule management › creating a rule applies it to existing uncategorized transactions (line 68)
- expected: [chromium] Categorization rule management › override warning blocks accidental overwrites (line 114)
- expected: [chromium] Categorization rule management › reordering rules changes which one wins on a fresh import (line 145)
- expected: [chromium] Categorization rule management › deleting a rule does not retroactively recategorize (line 213)

### `tests/e2e/import-streaming.spec.ts`

- expected: [chromium] Streaming Import Categorization › categorizing step shows progress bar and row count (line 51)
- expected: [chromium] Streaming Import Categorization › new rules appear during categorization (line 72)
- expected: [chromium] Streaming Import Categorization › rule-matched rows show in summary counts (line 90)
- expected: [chromium] Streaming Import Categorization › cancel import returns to upload step (line 112)
- expected: [chromium] Streaming Import Categorization › mismatched AI patterns are tracked (line 134)

### `tests/e2e/import-summary.spec.ts`

- expected: [chromium] Import summary details › summary lists each duplicate row (line 59)
- expected: [chromium] Import summary details › summary lists each error row with its message (line 80)
- expected: [chromium] Import summary details › no duplicate or error sections when counts are zero (line 108)

### `tests/e2e/recategorize.spec.ts`

- expected: [chromium] Re-categorize Transactions › re-categorize only uncategorized transactions (line 51)
- expected: [chromium] Re-categorize Transactions › re-categorize overwrite all re-applies rules (line 67)
- expected: [chromium] Re-categorize Transactions › re-categorize without AI shows modal without AI toggle (line 83)
- expected: [chromium] Re-categorize Transactions › re-categorize shows zero when no transactions match (line 103)

### `tests/e2e/receipt-viewer.spec.ts`

- expected: [chromium] Receipt Viewer › shows receipt indicator for receipt-backed transaction (line 34)
- expected: [chromium] Receipt Viewer › does not show receipt indicator for plain transaction (line 49)
- expected: [chromium] Receipt Viewer › clicking receipt indicator opens viewer page (line 61)
- expected: [chromium] Receipt Viewer › viewer shows receipt metadata (line 79)
- expected: [chromium] Receipt Viewer › viewer shows items table (line 92)
- expected: [chromium] Receipt Viewer › back button returns to transactions list (line 107)
- expected: [chromium] Receipt Viewer › shows empty state for transaction without receipt (line 128)
- expected: [chromium] Receipt Viewer › another user's receipt is not accessible (IDOR) (line 139)
- expected: [chromium] Receipt Viewer › displays receipt image in viewer (line 159)
- expected: [chromium] Receipt Viewer › shows sum reconciliation in viewer (line 174)

### `tests/e2e/receipts-scanning.spec.ts`

- expected: [chromium] Receipt Scanning › uploads receipt and shows extracted data (line 24)
- expected: [chromium] Receipt Scanning › AI extracts items correctly with mocked response (line 44)
- expected: [chromium] Receipt Scanning › shows loading state during processing (line 62)
- expected: [chromium] Receipt Scanning › suggested parent category is shown (line 74)
- expected: [chromium] Receipt Scanning › rejects unsupported file types (line 86)
- expected: [chromium] Receipt Scanning › shows image preview after upload (line 98)
- expected: [chromium] Receipt Scanning › scan receipt page is reachable from the sidebar (line 110)
- expected: [chromium] Receipt Scanning › items table shows correct columns (no Qty/Unit Price) (line 119)
- expected: [chromium] Receipt Scanning › receipt total is displayed (line 136)
- expected: [chromium] Receipt Scanning › item category defaults to AI suggested category (line 148)
- expected: [chromium] Receipt Scanning › total price column is editable (line 165)
- expected: [chromium] Receipt Scanning › suggested parent category is editable (line 187)
- expected: [chromium] Receipt Scanning › item category options filtered by selected parent category (line 206)
- expected: [chromium] Receipt Scanning › edit extracted item (line 235)
- expected: [chromium] Receipt Scanning › change item category (line 248)
- expected: [chromium] Receipt Scanning › delete extracted item (line 264)
- expected: [chromium] Receipt Scanning › add new item (line 284)
- expected: [chromium] Receipt Scanning › sum reconciliation displayed (line 299)
- expected: [chromium] Receipt Scanning › closest amount transaction suggested on same day (line 318)
- expected: [chromium] Receipt Scanning › no match shows create new option (line 338)
- expected: [chromium] Receipt Scanning › save button is enabled when account is auto-selected (line 354)

### `tests/e2e/security-headers.spec.ts`

- expected: [chromium] Security headers & CSRF › responses carry the standard security headers (line 5)
- expected: [chromium] Security headers & CSRF › cross-site POST requests are rejected with 403 (line 19)
- expected: [chromium] Security headers & CSRF › same-origin POST requests are not blocked (line 33)

### `tests/e2e/setup.spec.ts`

- expected: [setup] Setup Flow › shows setup page when no users exist (line 9)
- expected: [setup] Setup Flow › rejects a too-common password (line 17)
- expected: [setup] Setup Flow › can create first account on setup page (line 29)

### `tests/e2e/sidebar.spec.ts`

- expected: [chromium] Sidebar Navigation › sidebar navigation is visible on desktop (line 10)
- expected: [chromium] Sidebar Navigation › sidebar navigation links work correctly (line 15)
- expected: [chromium] Sidebar Navigation › mobile hamburger button opens sidebar (line 29)

### `tests/e2e/transactions-crud.spec.ts`

- expected: [chromium] Transaction CRUD › creates a new expense transaction (line 64)
- expected: [chromium] Transaction CRUD › creates a new income transaction (line 85)
- expected: [chromium] Transaction CRUD › shows validation error when account is missing (line 104)
- expected: [chromium] Transaction CRUD › shows validation error when amount is zero (line 124)
- expected: [chromium] Transaction CRUD › edits an existing transaction (line 148)
- expected: [chromium] Transaction CRUD › edit form is pre-filled with existing data (line 177)
- expected: [chromium] Transaction CRUD › cancel edit form discards changes (line 197)
- expected: [chromium] Transaction CRUD › cancel delete confirmation keeps transaction (line 229)
- expected: [chromium] Transaction CRUD › deletes a transaction (line 257)

### `tests/e2e/transactions-list.spec.ts`

- expected: [chromium] Transaction List Page › empty state displays when no transactions exist (line 68)
- unexpected: [chromium] Transaction List Page › table displays transactions with correct columns (line 80)
- expected: [chromium] Transaction List Page › sorting by date works (line 102)
- expected: [chromium] Transaction List Page › sorting by amount changes order (line 120)
- expected: [chromium] Transaction List Page › filtering by account narrows the list (line 140)
- expected: [chromium] Transaction List Page › filtering by date range works (line 163)
- expected: [chromium] Transaction List Page › filtering by category narrows the list (line 184)
- expected: [chromium] Transaction List Page › filtering by amount range works (line 206)
- expected: [chromium] Transaction List Page › text search on description works (line 227)
- expected: [chromium] Transaction List Page › pagination controls work (line 247)
- expected: [chromium] Transaction List Page › pagination page size selector works (line 271)
- expected: [chromium] Transaction List Page › amounts are color-coded by type (line 295)
- expected: [chromium] Transaction List Page › sorting by category works (line 326)
- expected: [chromium] Transaction List Page › mobile viewport shows card layout instead of table (line 364)
- expected: [chromium] Transaction List Page › reset filters clears all filters (line 392)

## After budgets (2026-12-04)

Counts after the Budgets page job, from `bash factory/checks.sh` in the job worktree:

| Step | Passed | Notes |
| --- | --- | --- |
| `vitest run` | 335 | 332 + 3 new in `tests/unit/budgets-table.test.tsx` |
| `playwright test` | 163 | 150 + 13 new in `tests/e2e/budgets.spec.ts` |
| engine `pytest` | 137 | |

The gate runs `pnpm run check` with `TZ=UTC`, which avoids the time-zone failure described above. One gate run hit a timeout in `tests/e2e/import-rules.spec.ts:213` ("deleting a rule does not retroactively recategorize"); the rerun passed.
