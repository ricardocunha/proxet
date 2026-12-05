// Scenario 7: a CSV import of 1,000 rows costs one budget evaluation, not
// one per row. Drives confirmImport's real handler (in-process, see
// server-fn-harness.ts) against a counting fake engine over HTTP.
// Run: pnpm exec vitest run --config scripts/review/vitest.config.ts tests/review/import-evaluations.review.ts
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const PORT = 8094;
vi.hoisted(() => {
  process.env.BUDGET_ENGINE_URL = "http://127.0.0.1:8094";
});
vi.mock("#/server/session", async (orig) => ({
  ...(await orig<object>()),
  requireUserId: async () => "review-import-user",
}));
vi.mock("@tanstack/react-start", async (orig) => {
  const { createServerFnInProcess } = await import("./server-fn-harness.ts");
  return { ...(await orig<object>()), createServerFn: createServerFnInProcess };
});

import { eq } from "drizzle-orm";
import { db, schema } from "../../src/db/index.ts";
import { confirmImport } from "../../src/server/imports.functions.ts";
import { startFakeEngine, type FakeEngine } from "./fake-engine.ts";
import { startRecording, stopRecording } from "./query-log.ts";

const USER = "review-import-user";
const ACCOUNT = "review-import-acct";
const ROWS = 1000;
let engine: FakeEngine;

const month = new Date().toISOString().slice(0, 7);

beforeAll(async () => {
  engine = await startFakeEngine(PORT);
  await db.insert(schema.users).values({ id: USER, username: USER, password_hash: "x" });
  await db.insert(schema.accounts).values({ id: ACCOUNT, user_id: USER, name: "Main" });
  await db
    .insert(schema.categories)
    .values([{ id: "review-import-food", user_id: USER, name: "Food" }]);
  await db.insert(schema.budgets).values({
    id: "review-import-budget",
    user_id: USER,
    category_id: "review-import-food",
    limit_minor: 100,
  });
});

afterAll(async () => {
  await engine.close();
});

async function waitForQuiet(ms = 1500) {
  let last = -1;
  while (last !== engine.calls) {
    last = engine.calls;
    await new Promise((r) => setTimeout(r, ms));
  }
}

it("a 1,000-row CSV import makes one engine call and one alert check", async () => {
  const lines = ["date,amount,description,category"];
  for (let i = 0; i < ROWS; i++) {
    const day = String((i % 28) + 1).padStart(2, "0");
    lines.push(`${month}-${day},-${(i % 50) + 1}.00,shop ${i},Food`);
  }
  const data = Buffer.from(lines.join("\n")).toString("base64");

  startRecording();
  const chunks: { type: string; summary?: { imported: number } }[] = [];
  const stream = (confirmImport as unknown as (o: unknown) => AsyncIterable<{ type: string }>)({
    data: {
      filename: "review.csv",
      data,
      format: "generic",
      mapping: { date: "date", amount: "amount", description: "description", category: "category" },
      accountId: ACCOUNT,
    },
  });
  for await (const chunk of stream) chunks.push(chunk);
  await waitForQuiet();
  const sql = stopRecording();

  const complete = chunks.find((c) => c.type === "complete");
  expect(complete?.summary?.imported).toBe(ROWS);

  const alertChecks = sql.filter((s) =>
    /^select "id" from "budgets" where "budgets"\."user_id" = \$1 limit \$2$/.test(s),
  ).length;
  const ledger = await db
    .select()
    .from(schema.budget_notifications)
    .where(eq(schema.budget_notifications.user_id, USER));
  process.stderr.write(
    `>> scenario7 rows=${ROWS} statements=${sql.length} engineCalls=${engine.calls} alertChecks=${alertChecks} requestBytes=${engine.bodyBytes.join(",")} ledgerRows=${ledger.length}\n`,
  );
  expect(engine.calls).toBe(1);
  expect(alertChecks).toBe(1);
  expect(ledger).toHaveLength(1);
});
