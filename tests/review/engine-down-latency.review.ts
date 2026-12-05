// Scenario 8: with the engine healthy, unreachable (nothing listening) or
// hanging (accepts, never answers), how long do writes and the Budgets page
// wait? Real handlers in-process (server-fn-harness.ts), PGlite in memory,
// fake engine over HTTP on 127.0.0.1:8094. Modes are interleaved per round.
// Run: pnpm exec vitest run --config scripts/review/vitest.config.ts tests/review/engine-down-latency.review.ts
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BUDGET_ENGINE_URL = "http://127.0.0.1:8094";
});
vi.mock("#/server/session", async (orig) => ({
  ...(await orig<object>()),
  requireUserId: async () => "review-latency-user",
}));
vi.mock("@tanstack/react-start", async (orig) => {
  const { createServerFnInProcess } = await import("./server-fn-harness.ts");
  return { ...(await orig<object>()), createServerFn: createServerFnInProcess };
});

import { db, schema } from "../../src/db/index.ts";
import { createTransaction } from "../../src/server/transactions.functions.ts";
import {
  createBudget,
  getBudgetsOverview,
  updateBudgetLimit,
} from "../../src/server/budgets.functions.ts";
import { startFakeEngine, type FakeEngine } from "./fake-engine.ts";

const PORT = 8094;
const USER = "review-latency-user";
const ACCOUNT = "review-latency-acct";
const ROUNDS = 7;
type Mode = "healthy" | "unreachable" | "hanging";
const MODES: Mode[] = ["healthy", "unreachable", "hanging"];
const today = new Date().toISOString().slice(0, 10);
const call = <T>(fn: unknown, data?: unknown) =>
  (fn as (o: { data?: unknown }) => Promise<T>)({ data });

let current: FakeEngine | null = null;
async function setMode(mode: Mode) {
  if (current) await current.close();
  current =
    mode === "unreachable" ? null : await startFakeEngine(PORT, mode === "healthy" ? "ok" : "hang");
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const t = performance.now();
  const value = await fn();
  return { ms: performance.now() - t, value };
}

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return {
    median: +s[Math.floor(s.length / 2)].toFixed(1),
    min: +s[0].toFixed(1),
    max: +s[s.length - 1].toFixed(1),
  };
};

beforeAll(async () => {
  await db.insert(schema.users).values({ id: USER, username: USER, password_hash: "x" });
  await db.insert(schema.accounts).values({ id: ACCOUNT, user_id: USER, name: "Main" });
  // Pro plan: the free plan's budget cap would stop the createBudget rounds.
  await db.insert(schema.subscriptions).values({ user_id: USER, plan: "pro", status: "active" });
  await db
    .insert(schema.categories)
    .values(
      Array.from({ length: 2 + ROUNDS * MODES.length }, (_, i) => ({
        id: `review-lat-cat-${i}`,
        user_id: USER,
        name: `C${i}`,
      })),
    );
  await db
    .insert(schema.budgets)
    .values({
      id: "review-lat-budget",
      user_id: USER,
      category_id: "review-lat-cat-0",
      limit_minor: 100_00,
    });
});

afterAll(async () => {
  if (current) await current.close();
});

type Stats = { median: number; min: number; max: number };
let table: Record<string, Record<Mode, Stats>> = {};

it("measures each path under each engine mode (interleaved rounds)", async () => {
  const results: Record<string, Record<Mode, number[]>> = {
    createTransaction: { healthy: [], unreachable: [], hanging: [] },
    overview: { healthy: [], unreachable: [], hanging: [] },
    createBudget: { healthy: [], unreachable: [], hanging: [] },
    updateBudgetLimit: { healthy: [], unreachable: [], hanging: [] },
  };
  const engineAvailable: Record<Mode, boolean[]> = { healthy: [], unreachable: [], hanging: [] };
  let nextCat = 2;
  // warm-up round, not reported
  await setMode("healthy");
  await call(createTransaction, {
    accountId: ACCOUNT,
    date: today,
    amountMinor: -100,
    categoryId: "review-lat-cat-0",
  });
  await call(getBudgetsOverview);
  await new Promise((r) => setTimeout(r, 200));

  for (let round = 0; round < ROUNDS; round++) {
    for (const mode of MODES) {
      await setMode(mode);
      const tx = await timed(() =>
        call<{ id?: string; error?: string }>(createTransaction, {
          accountId: ACCOUNT,
          date: today,
          amountMinor: -100,
          categoryId: "review-lat-cat-0",
        }),
      );
      expect(tx.value.id).toBeTruthy();
      results.createTransaction[mode].push(tx.ms);

      const ov = await timed(() => call<{ engineAvailable: boolean }>(getBudgetsOverview));
      results.overview[mode].push(ov.ms);
      engineAvailable[mode].push(ov.value.engineAvailable);

      const cb = await timed(() =>
        call<{ success?: true; data?: { id: string } }>(createBudget, {
          categoryId: `review-lat-cat-${nextCat++}`,
          limit: "50.00",
        }),
      );
      expect(cb.value.success).toBe(true);
      results.createBudget[mode].push(cb.ms);

      const ub = await timed(() =>
        call<{ success?: true }>(updateBudgetLimit, { id: "review-lat-budget", limit: "100.00" }),
      );
      expect(ub.value.success).toBe(true);
      results.updateBudgetLimit[mode].push(ub.ms);
    }
  }
  table = Object.fromEntries(
    Object.entries(results).map(([k, v]) => [
      k,
      Object.fromEntries(MODES.map((m) => [m, stats(v[m])])) as Record<Mode, Stats>,
    ]),
  );
  process.stderr.write(`>> scenario8 rounds=${ROUNDS} ms=${JSON.stringify(table)}\n`);
  process.stderr.write(
    `>> scenario8 overview.engineAvailable=${JSON.stringify(engineAvailable)}\n`,
  );
  expect(engineAvailable.hanging.every((v) => v === false)).toBe(true);
  expect(engineAvailable.unreachable.every((v) => v === false)).toBe(true);
});

it("createTransaction keeps its healthy response time with the engine unreachable or hanging", () => {
  expect(table.createTransaction.hanging.median).toBeLessThan(
    table.createTransaction.healthy.median + 50,
  );
  expect(table.createTransaction.unreachable.median).toBeLessThan(
    table.createTransaction.healthy.median + 50,
  );
});

it("the Budgets overview under a hanging engine waits no longer than the 2 s client timeout", () => {
  expect(table.overview.hanging.median).toBeLessThan(2000 + 100);
});

// Design section 6: "Budget CRUD. It does not need the engine. Create, edit,
// and delete keep working." suppressIfOver is awaited inside create and
// update (budgets.server.ts:102 and :126), so a hanging engine holds them for
// the full client timeout.
it("createBudget and updateBudgetLimit keep their healthy response time under a hanging engine", () => {
  expect(table.createBudget.hanging.median).toBeLessThan(table.createBudget.healthy.median + 50);
  expect(table.updateBudgetLimit.hanging.median).toBeLessThan(
    table.updateBudgetLimit.healthy.median + 50,
  );
});
