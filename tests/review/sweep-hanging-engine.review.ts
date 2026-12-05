// Scenario 11: what the hourly sweep does when the engine hangs. Users are
// checked one at a time, so each waits the full 2 s client timeout, and an
// engine-unavailable result is not counted as a failure in the summary.
// Fake hanging engine on 127.0.0.1:8094 (port must be free).
// Run: pnpm exec vitest run --config scripts/review/vitest.config.ts tests/review/sweep-hanging-engine.review.ts
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BUDGET_ENGINE_URL = "http://127.0.0.1:8094";
});

import { db, schema } from "../../src/db/index.ts";
import { runBudgetAlertSweep } from "../../src/server/budget-alerts.server.ts";
import { startFakeEngine, type FakeEngine } from "./fake-engine.ts";

const USERS = 5;
let engine: FakeEngine;
const warnings: string[] = [];
const logger = {
  info: () => {},
  warn: (_f: object, m: string) => void warnings.push(m),
  error: (_f: object, m: string) => void warnings.push(m),
};

beforeAll(async () => {
  engine = await startFakeEngine(8094, "hang");
  for (let i = 0; i < USERS; i++) {
    const u = `review-sweep-${i}`;
    await db.insert(schema.users).values({ id: u, username: u, password_hash: "x" });
    await db.insert(schema.categories).values({ id: `${u}-c`, user_id: u, name: "C" });
    await db
      .insert(schema.budgets)
      .values({ id: `${u}-b`, user_id: u, category_id: `${u}-c`, limit_minor: 100 });
  }
});

afterAll(async () => {
  await engine.close();
});

it("a sweep over 5 budget users with a hanging engine takes 5 x 2 s and reports failed: 0", async () => {
  const t = performance.now();
  const summary = await runBudgetAlertSweep({ logger });
  const ms = performance.now() - t;
  process.stderr.write(
    `>> scenario11 sweep users=${summary.users} ms=${Math.round(ms)} summary=${JSON.stringify(summary)} warnings=${warnings.length}\n`,
  );
  expect(summary.users).toBe(USERS);
  expect(ms).toBeGreaterThan(USERS * 2000);
  expect(warnings.filter((w) => w.includes("engine unavailable"))).toHaveLength(USERS);
  // The summary the sweep logs says nothing failed although no user was checked.
  expect(summary.failed).toBe(0);
});
