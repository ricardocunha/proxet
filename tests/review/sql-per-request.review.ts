// Scenario 10: SQL statements per Budgets overview and per alert check with
// 1, 5 and 20 budgets, counted by a statement logger on the PGlite client
// (query-log.ts), plus EXPLAIN for the month query on PGlite. In-process
// fake engine (deps.engine) so the count is only the app's SQL.
// Run: pnpm exec vitest run --config scripts/review/vitest.config.ts tests/review/sql-per-request.review.ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import { db, schema } from "../../src/db/index.ts";
import { getBudgetsOverviewForUser } from "../../src/server/budgets.server.ts";
import { checkBudgetAlerts } from "../../src/server/budget-alerts.server.ts";
import type { BudgetEngine, EngineRequest } from "../../src/server/budget-engine.server.ts";
import { recordStatements } from "./query-log.ts";

const NOW = new Date();
const MONTH = NOW.toISOString().slice(0, 7);
const SIZES = [1, 5, 20];
const users = SIZES.map((n) => `review-sql-${n}`);

/** Real rules, in-process: spent per category from signed rows. */
const engine: BudgetEngine = async (req: EngineRequest) => {
  const spent = new Map<string, number>();
  for (const t of req.transactions) {
    if (t.amount_minor < 0 && t.category_id)
      spent.set(t.category_id, (spent.get(t.category_id) ?? 0) - t.amount_minor);
  }
  const notified = new Set(req.notified_budget_ids);
  return {
    ok: true,
    response: {
      contract_version: 1,
      month: req.month,
      results: req.budgets.map((b) => {
        const s = spent.get(b.category_id) ?? 0;
        return {
          budget_id: b.id,
          limit_minor: b.limit_minor,
          spent_minor: s,
          remaining_minor: b.limit_minor - s,
          status: s > b.limit_minor ? ("over" as const) : ("within" as const),
          notify: s > b.limit_minor && !notified.has(b.id),
        };
      }),
    },
  };
};

beforeAll(async () => {
  for (const [i, n] of SIZES.entries()) {
    const u = users[i];
    await db
      .insert(schema.users)
      .values({
        id: u,
        username: u,
        password_hash: "x",
        email: `${u}@example.test`,
        email_verified_at: new Date(),
      });
    await db.insert(schema.accounts).values({ id: `${u}-acct`, user_id: u, name: "A" });
    await db
      .insert(schema.categories)
      .values(
        Array.from({ length: n }, (_, k) => ({ id: `${u}-c${k}`, user_id: u, name: `C${k}` })),
      );
    await db
      .insert(schema.budgets)
      .values(
        Array.from({ length: n }, (_, k) => ({
          id: `${u}-b${k}`,
          user_id: u,
          category_id: `${u}-c${k}`,
          limit_minor: 100,
        })),
      );
    // every budget over: 2 rows of -100.00 per category this month
    await db.insert(schema.transactions).values(
      Array.from({ length: n * 2 }, (_, k) => ({
        id: `${u}-t${k}`,
        user_id: u,
        account_id: `${u}-acct`,
        date: `${MONTH}-01`,
        amount_minor: -10000,
        category_id: `${u}-c${k % n}`,
      })),
    );
  }
});

afterAll(async () => {
  await db
    .delete(schema.budget_notifications)
    .where(inArray(schema.budget_notifications.user_id, users));
});

const counts: Record<string, Record<number, number>> = {
  overview: {},
  firstCheck: {},
  steadyCheck: {},
};

describe("statements per request", () => {
  it.each(SIZES)("counts statements with %i budgets", async (n) => {
    const u = `review-sql-${n}`;
    const ov = await recordStatements(() => getBudgetsOverviewForUser(u, { engine, now: NOW }));
    expect(ov.result.budgets.every((b) => b.status === "over")).toBe(true);
    counts.overview[n] = ov.sql.length;

    const first = await recordStatements(() =>
      checkBudgetAlerts(u, { engine, now: NOW, sendEmail: async () => {} }),
    );
    expect(first.result.sent).toBe(n);
    counts.firstCheck[n] = first.sql.length;

    const steady = await recordStatements(() =>
      checkBudgetAlerts(u, { engine, now: NOW, sendEmail: async () => {} }),
    );
    expect(steady.result.claimed).toBe(0);
    counts.steadyCheck[n] = steady.sql.length;
    process.stderr.write(
      `>> scenario10 budgets=${n} overview=${ov.sql.length} firstCheck=${first.sql.length} steadyCheck=${steady.sql.length}\n`,
    );
    if (n === 5)
      process.stderr.write(
        `>> scenario10 firstCheck statements (5 budgets):\n${first.sql.map((s) => "   " + s.slice(0, 140)).join("\n")}\n`,
      );
  });

  it("the overview runs the same number of statements for 1, 5 and 20 budgets", () => {
    expect(new Set(Object.values(counts.overview)).size).toBe(1);
  });

  it("an alert check with nothing to notify runs the same number of statements for 1, 5 and 20 budgets", () => {
    expect(new Set(Object.values(counts.steadyCheck)).size).toBe(1);
  });

  // The notify loop (budget-alerts.server.ts:119-159) runs one ledger insert
  // and one category-name select per budget that crosses its limit.
  it("an alert check where every budget crosses runs the same number of statements for 1, 5 and 20 budgets", () => {
    expect(new Set(Object.values(counts.firstCheck)).size).toBe(1);
  });
});

describe("EXPLAIN on PGlite", () => {
  it("shows the plan of the month query with 200,000 rows over 50 users", async () => {
    const u = "review-explain-user";
    await db.insert(schema.users).values({ id: u, username: u, password_hash: "x" });
    await db.insert(schema.accounts).values({ id: `${u}-acct`, user_id: u, name: "A" });
    await db.insert(schema.categories).values({ id: `${u}-c`, user_id: u, name: "C" });
    // 50 users x 4,000 rows spread over 12 months; one of them is u.
    for (let k = 0; k < 49; k++) {
      const o = `review-explain-other-${k}`;
      await db.insert(schema.users).values({ id: o, username: o, password_hash: "x" });
      await db.insert(schema.accounts).values({ id: `${o}-acct`, user_id: o, name: "A" });
    }
    await db.execute(sql`
      insert into transactions (id, user_id, account_id, date, amount_minor, category_id)
      select 'rx-' || g, case when g % 50 = 0 then ${u} else 'review-explain-other-' || (g % 50 - 1) end,
             case when g % 50 = 0 then ${u + "-acct"} else 'review-explain-other-' || (g % 50 - 1) || '-acct' end,
             (date '2026-01-01' + (g % 365)), -100, case when g % 50 = 0 then ${u + "-c"} else null end
      from generate_series(1, 200000) g`);
    await db.execute(sql`analyze transactions`);
    const plan = await db.execute(sql`explain (analyze, costs, buffers off)
      select "category_id", "amount_minor", "date" from "transactions"
      where ("transactions"."user_id" = ${u} and "transactions"."category_id" is not null
        and "transactions"."date" >= ${"2026-06-01"} and "transactions"."date" < ${"2026-07-01"})
      order by "transactions"."date" asc, "transactions"."id" asc`);
    const lines = (plan.rows as { "QUERY PLAN": string }[]).map((r) => r["QUERY PLAN"]);
    process.stderr.write(
      `>> scenario10 PGlite EXPLAIN:\n${lines.map((l) => "   " + l).join("\n")}\n`,
    );
    expect(lines.join("\n")).toContain("transactions_user_date_idx");
  });
});
