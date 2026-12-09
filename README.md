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

The Budgets page is at `/budgets` (sidebar entry after Categories).
[Demo](#demo) below shows it with data.

Project conventions are documented in [CLAUDE.md](CLAUDE.md) (identical to
[AGENTS.md](AGENTS.md)).

## Demo

Start the engine and the app in two terminals. Ports 8001 and 3000 must be
free.

```bash
pnpm run engine              # budget engine on 127.0.0.1:8001
TEST_MODE=1 pnpm run dev     # app on 127.0.0.1:3000, in-memory database
```

Open <http://127.0.0.1:3000/test-demo-budgets>. It creates a fresh verified
user, signs you in and redirects to `/budgets`. Nothing has to be filled in
by hand. The user gets:

| What         | Seeded                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------- |
| Categories   | The default tree, such as Groceries / Vegetables, Transport / Fuel, Entertainment / Dining Out     |
| Account      | `Main` (PLN)                                                                                       |
| Budgets      | Groceries 500.00, Transport 400.00, Entertainment 200.00 (the free-plan limit of 3)                |
| Transactions | Vegetables -320.00, Supermarket -210.00, refund +50.00, Fuel -120.00, a train pass -900.00 last month |

A budget needs a category. A spent figure needs a transaction, which needs
an account.

Walkthrough:

1. `/budgets` shows three states. Groceries has 530.00 spent and is over by
   30.00: the Vegetables expense rolls up to its parent and the refund does
   not count. Transport has 120.00 spent and 280.00 left: last month's
   expense does not count. Entertainment has nothing spent. The add form is
   replaced by the free-plan limit message and an upgrade link.
2. `/test-emails` lists the captured emails as JSON. It holds one, for
   Groceries. Add `?to=<address>` to filter by recipient.
3. On `/transactions`, add an expense of 150.00 on account Main, category
   Dining Out. Entertainment shows 150.00 spent and 50.00 left. Add 60.00 on
   Entertainment: it shows 210.00, over by 10.00, and `/test-emails` holds a
   second email.
4. Add 20.00 more on Entertainment. Spent is 230.00 and there are still two
   emails: at most one per budget per month.
5. Add 1000.00 on Entertainment with **Income** checked. Spent does not move.
6. On `/budgets`, remove Transport: the add form returns, without the
   categories that already have a budget. Add Health with 300.00. Edit
   Groceries to 600.00: the badge goes and it shows 70.00 left.
7. Stop the engine and reload `/budgets`. Limits stay, Spent and Left show
   a dash and a notice says the figures are unavailable. Start the engine
   again and they return.

The data is in memory, so restarting the app clears it. Each visit to
`/test-demo-budgets` creates a new user. The seeded transactions carry a UTC
date, so west of UTC the list shows them one day early.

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
