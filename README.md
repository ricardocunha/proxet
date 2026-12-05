# Finance Tracker — take-home task

A personal finance tracker built with TanStack Start, Drizzle (Postgres via
embedded PGlite), TanStack Query, Tailwind/shadcn UI and Paraglide i18n.

**Your task is in [TASK.md](TASK.md).**

## Getting started

Requirements: Node.js 22+ and pnpm 10 (`corepack enable` will pick up the
pinned version). Use `pnpm`, not `npm`.

```bash
pnpm install
pnpm exec playwright install chromium   # for E2E tests
pnpm run dev                            # http://127.0.0.1:3000
```

No `.env` is needed for local development: the database is an embedded
PGlite instance under `./data/pg`. See `.env.example` for optional settings
(set `AI_FAKE=1` if you don't want to configure an AI provider).

The budget engine (Python 3.12, needs [uv](https://docs.astral.sh/uv/)) is a
separate service: `pnpm run engine` serves it on 127.0.0.1:8001 (`--port`,
`--host` to override) and `pnpm run test:py` runs its checks. See
[docs/architecture/budget-engine.md](docs/architecture/budget-engine.md).
The Node app finds it at `BUDGET_ENGINE_URL` (default
`http://127.0.0.1:8001`); `BILLING_FREE_MAX_BUDGETS` (default 3) sets the
free-plan budget limit. If the engine is down, the budgets overview shows
limits without spent figures. CI publishes the engine as its own image;
see [docs/runbooks/deploy.md](docs/runbooks/deploy.md) for running both on a
private network (never publish the engine's port).
`bash scripts/smoke-images.sh` (Docker needed; `--no-engine` for the negative
control; `SMOKE_APP_PORT` sets the host port) builds both images and checks
them end to end.

`pnpm run check` runs typecheck, lint, unit tests and E2E tests together.
The E2E step starts its own budget engine on 127.0.0.1:8001 and the app on
port 3000, so stop a local `pnpm run engine` and `pnpm run dev` first.

The Budgets page is at `/budgets` (sidebar entry after Categories). To see it
with data, start the app with `TEST_MODE=1` and open `/test-demo-budgets`: it
signs you in as a fresh demo user with budgets, one of them over, and
redirects to `/budgets`. The over-budget email is at
`/test-emails?to=<demo user>@example.com`.
Project conventions are documented in [CLAUDE.md](CLAUDE.md) (identical to
[AGENTS.md](AGENTS.md)).

## How we'd like you to work

You're welcome — encouraged — to use AI coding agents. Treat the task as
you would a real feature in an unfamiliar codebase.

In the interview we'll ask you to:

- walk us through your workflow and your conversations with the agent(s);
- explain the design of your solution and how it fits the existing code;
- demo the feature running locally.

Please keep your agent session history and any agent configuration you
used so you can show them. Note that `.gitignore` excludes `.claude/`,
`.agents/`, `.mcp.json` etc. — remove those entries if you'd like to commit
your setup.
