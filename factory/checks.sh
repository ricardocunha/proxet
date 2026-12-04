#!/usr/bin/env bash
# Product-owned: the deterministic checks every Round must pass. Runs inside the job worktree.
# Protected: a branch cannot change this file; edit it on main yourself.
# Every check that runs prints its name.
set -euo pipefail

run() {
  if command -v mise >/dev/null 2>&1; then mise exec node@22 -- "$@"; else "$@"; fi
}

echo "== pnpm install"
run pnpm install --frozen-lockfile

if [ -f services/budget-engine/pyproject.toml ]; then
  echo "== budget engine: ruff, format, pytest"
  (cd services/budget-engine && uv run ruff check . && uv run ruff format --check . && uv run pytest -q)
fi

# TZ=UTC matches CI. On a machine west of UTC, the starter's
# tests/e2e/transactions-list.spec.ts:80 fails (see docs/testing/baseline.md).
echo "== pnpm run check (TZ=UTC)"
TZ=UTC PLAYWRIGHT_HTML_OPEN=never run pnpm run check
