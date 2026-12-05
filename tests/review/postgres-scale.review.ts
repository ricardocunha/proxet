// Scenarios 9 and 10 on real Postgres: a user with 20,000 transactions in the
// month among 1,000,000 rows. Request bytes, app-side build time
// (buildEngineRequest on node-postgres), the real engine's time, EXPLAIN of
// the month query, and the same figures for a pre-aggregated request.
// Needs REVIEW_PG_URL (empty Postgres) and REVIEW_ENGINE_URL (real engine).
// Run: REVIEW_PG_URL=postgres://postgres:review@127.0.0.1:55434/postgres \
//      REVIEW_ENGINE_URL=http://127.0.0.1:8094 \
//      pnpm exec vitest run --config scripts/review/vitest.config.ts tests/review/postgres-scale.review.ts
import { afterAll, beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "../../src/db/schema.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import {
  buildEngineRequest,
  evaluateBudgets,
  type EngineRequest,
} from "../../src/server/budget-engine.server.ts";

const PG_URL = process.env.REVIEW_PG_URL;
const ENGINE = process.env.REVIEW_ENGINE_URL;
const RUNS = 9;
const USER = "pg-scale-user";
const MONTH = "2026-12";
const MONTH_ROWS = 20_000;
const TOTAL_ROWS = 1_000_000;
const CATEGORIES = 40;
const BUDGETS = 20;

let pool: pg.Pool;
let pdb: NodePgDatabase<typeof schema>;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const range = (xs: number[]) => `${Math.min(...xs).toFixed(1)}..${Math.max(...xs).toFixed(1)}`;
const out = (s: string) => process.stderr.write(`>> ${s}\n`);

async function timeIt<T>(fn: () => Promise<T>): Promise<[number, T]> {
  const t = performance.now();
  const v = await fn();
  return [performance.now() - t, v];
}

async function postEngine(body: string): Promise<{ ms: number; status: number; text: string }> {
  const t = performance.now();
  const res = await fetch(`${ENGINE}/v1/evaluate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  const text = await res.text();
  return { ms: performance.now() - t, status: res.status, text };
}

beforeAll(async () => {
  if (!PG_URL) return;
  pool = new pg.Pool({ connectionString: PG_URL, max: 10 });
  pdb = drizzle(pool, { schema });
  await runMigrations(pdb as never, "node-postgres");
  await pdb.execute(
    sql`truncate budget_notifications, budgets, transactions, import_batches, categories, accounts, subscriptions, users cascade`,
  );
  await pdb.execute(
    sql`insert into users (id, username, password_hash) select 'u' || g, 'u' || g, 'x' from generate_series(1, 49) g`,
  );
  await pdb.execute(
    sql`insert into users (id, username, password_hash) values (${USER}, ${USER}, 'x')`,
  );
  await pdb.execute(
    sql`insert into accounts (id, user_id, name) select 'a-' || id, id, 'A' from users`,
  );
  await pdb.execute(sql`insert into categories (id, user_id, name, parent_id)
    select 'c-' || g, ${USER}, 'C' || g, case when g > 10 then 'c-' || (g % 10 + 1) else null end from generate_series(1, ${sql.raw(String(CATEGORIES))}) g`);
  await pdb.execute(sql`insert into budgets (id, user_id, category_id, limit_minor)
    select 'b-' || g, ${USER}, 'c-' || g, 5000000 from generate_series(1, ${sql.raw(String(BUDGETS))}) g`);
  // the user: 20,000 rows in the month, 90% categorized expenses
  await pdb.execute(sql`insert into transactions (id, user_id, account_id, date, amount_minor, category_id)
    select 'm-' || g, ${USER}, ${"a-" + USER}, ${MONTH + "-01"}::date + (g % 31),
           case when g % 10 = 0 then 250000 else -((g % 9000) + 100) end,
           'c-' || (g % ${sql.raw(String(CATEGORIES))} + 1)
    from generate_series(1, ${sql.raw(String(MONTH_ROWS))}) g`);
  // everyone else: the rest of the 1,000,000 rows over the past year
  await pdb.execute(sql`insert into transactions (id, user_id, account_id, date, amount_minor, category_id)
    select 'o-' || g, 'u' || (g % 49 + 1), 'a-u' || (g % 49 + 1), date '2025-12-01' + (g % 395), -100, null
    from generate_series(1, ${sql.raw(String(TOTAL_ROWS - MONTH_ROWS))}) g`);
  await pdb.execute(sql`analyze`);
}, 600_000);

afterAll(async () => {
  await pool?.end();
});

it.skipIf(!PG_URL)(
  "EXPLAIN the month query on Postgres uses transactions_user_date_idx",
  async () => {
    const plan = await pdb.execute(sql`explain (analyze, buffers off)
    select "category_id", "amount_minor", "date" from "transactions"
    where ("transactions"."user_id" = ${USER} and "transactions"."category_id" is not null
      and "transactions"."date" >= ${MONTH + "-01"} and "transactions"."date" < ${"2027-01-01"})
    order by "transactions"."date" asc, "transactions"."id" asc`);
    const lines = (plan.rows as { "QUERY PLAN": string }[]).map((r) => r["QUERY PLAN"]);
    out(
      `scenario10 Postgres 17 EXPLAIN (1,000,000 rows, user has 20,000 in month):\n${lines.map((l) => "   " + l).join("\n")}`,
    );
    const small = await pdb.execute(sql`explain
    select "category_id", "amount_minor", "date" from "transactions"
    where ("transactions"."user_id" = 'u7' and "transactions"."category_id" is not null
      and "transactions"."date" >= '2026-06-01' and "transactions"."date" < '2026-07-01')
    order by "transactions"."date" asc, "transactions"."id" asc`);
    out(
      `scenario10 Postgres EXPLAIN, a user with ~1,550 rows that month:\n${(small.rows as { "QUERY PLAN": string }[]).map((r) => "   " + r["QUERY PLAN"]).join("\n")}`,
    );
    expect(lines.join("\n")).toContain("transactions_user_date_idx");
  },
);

it.skipIf(!PG_URL || !ENGINE)(
  "20,000 rows: request bytes, build time, engine time, and the aggregated alternative",
  async () => {
    // warm-up
    await buildEngineRequest(USER, MONTH, pdb as never);
    const builds: number[] = [];
    let request!: EngineRequest;
    for (let i = 0; i < RUNS; i++) {
      const [ms, r] = await timeIt(() => buildEngineRequest(USER, MONTH, pdb as never));
      builds.push(ms);
      request = r;
    }
    const stringify: number[] = [];
    let body = "";
    for (let i = 0; i < RUNS; i++) {
      const [ms, b] = await timeIt(async () => JSON.stringify(request));
      stringify.push(ms);
      body = b;
    }
    const bytes = Buffer.byteLength(body);
    expect(request.transactions.length).toBe(MONTH_ROWS); // income rows are sent too (signed, not filtered)
    out(
      `scenario9 rows sent=${request.transactions.length} (incl. income rows: ${request.transactions.filter((t) => t.amount_minor >= 0).length}) categories=${request.categories.length} budgets=${request.budgets.length}`,
    );
    out(
      `scenario9 request bytes=${bytes} (${(bytes / request.transactions.length).toFixed(1)} B/row)`,
    );
    out(
      `scenario9 buildEngineRequest on Postgres: median ${median(builds).toFixed(1)} ms over ${RUNS} warm runs, range ${range(builds)}`,
    );
    out(
      `scenario9 JSON.stringify: median ${median(stringify).toFixed(1)} ms, range ${range(stringify)}`,
    );

    await postEngine(body);
    const engineMs: number[] = [];
    let full = "";
    for (let i = 0; i < RUNS; i++) {
      const r = await postEngine(body);
      expect(r.status).toBe(200);
      engineMs.push(r.ms);
      full = r.text;
    }
    out(
      `scenario9 engine round trip (real engine, ${bytes} B): median ${median(engineMs).toFixed(1)} ms over ${RUNS} warm runs, range ${range(engineMs)}`,
    );

    const viaClient: string[] = [];
    for (let i = 0; i < 3; i++)
      viaClient.push(String((await evaluateBudgets(request, { baseUrl: ENGINE })).ok));
    out(`scenario9 evaluateBudgets (2 s timeout) ok=${viaClient.join(",")}`);

    // Aggregated alternative: one row per category, expenses only, summed in SQL.
    // Contract-compatible: the engine sums expense rows per category, so one
    // summed row per category yields the same spent figures.
    const aggBuild: number[] = [];
    let agg!: EngineRequest;
    for (let i = 0; i < RUNS; i++) {
      const [ms, rows] = await timeIt(() =>
        pdb.execute(sql`select category_id, sum(amount_minor)::int as amount_minor from transactions
        where user_id = ${USER} and category_id is not null and amount_minor < 0
          and date >= ${MONTH + "-01"} and date < '2027-01-01' group by category_id order by category_id`),
      );
      aggBuild.push(ms);
      agg = {
        ...request,
        transactions: (rows.rows as { category_id: string; amount_minor: number }[]).map((r) => ({
          category_id: r.category_id,
          amount_minor: r.amount_minor,
          date: `${MONTH}-01`,
        })),
      };
    }
    const aggBody = JSON.stringify(agg);
    const aggEngine: number[] = [];
    let aggText = "";
    for (let i = 0; i < RUNS; i++) {
      const r = await postEngine(aggBody);
      aggEngine.push(r.ms);
      aggText = r.text;
    }
    out(
      `scenario9 aggregated: rows=${agg.transactions.length} bytes=${Buffer.byteLength(aggBody)} sql median ${median(aggBuild).toFixed(1)} ms range ${range(aggBuild)}; engine median ${median(aggEngine).toFixed(1)} ms range ${range(aggEngine)}`,
    );
    expect(JSON.parse(aggText).results).toEqual(JSON.parse(full).results);
  },
  600_000,
);
