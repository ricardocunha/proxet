// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";

// The budget notification ledger enforces "one per budget per month" in the
// database itself: a unique index on (budget_id, month). Raw SQL, so the
// rule is tested at the database layer whatever the server code does.

const userId = "ledgerschema-user";
const categoryId = "ledgerschema-cat";
const budgetId = "ledgerschema-budget";

/** Postgres SQLSTATE of a failed query (drizzle wraps the driver error). */
async function sqlState(query: Promise<unknown>): Promise<string | undefined> {
  try {
    await query;
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

function insertLedgerRow(id: string, month: string, outcome = "sent") {
  return db.execute(
    sql`INSERT INTO budget_notifications (id, user_id, budget_id, month, outcome) VALUES (${id}, ${userId}, ${budgetId}, ${month}, ${outcome})`,
  );
}

beforeAll(async () => {
  await db.insert(schema.users).values({
    id: userId,
    username: userId,
    password_hash: "x",
  });
  await db.insert(schema.categories).values({
    id: categoryId,
    user_id: userId,
    name: "Groceries",
  });
  await db.insert(schema.budgets).values({
    id: budgetId,
    user_id: userId,
    category_id: categoryId,
    limit_minor: 100,
  });
});

afterAll(async () => {
  await db.execute(
    sql`DELETE FROM budget_notifications WHERE user_id = ${userId}`,
  );
  await hardDeleteUser(userId);
});

describe("budget_notifications ledger", () => {
  it("has the outcomes sent, suppressed and no_recipient", () => {
    expect(schema.budget_notification_outcome.enumValues).toEqual([
      "sent",
      "suppressed",
      "no_recipient",
    ]);
  });

  it("accepts one row per budget and month, rejects a second, accepts the next month", async () => {
    expect(await sqlState(insertLedgerRow("ledger-dec", "2026-12"))).toBe(
      undefined,
    );
    expect(
      await sqlState(insertLedgerRow("ledger-dec-again", "2026-12", "suppressed")),
    ).toBe("23505");
    expect(await sqlState(insertLedgerRow("ledger-jan", "2027-01"))).toBe(
      undefined,
    );

    const rows = await db.execute(
      sql`SELECT id, created_at FROM budget_notifications WHERE budget_id = ${budgetId} ORDER BY month`,
    );
    expect(rows.rows.map((r) => (r as { id: string }).id)).toEqual([
      "ledger-dec",
      "ledger-jan",
    ]);
    expect((rows.rows[0] as { created_at: unknown }).created_at).not.toBeNull();
  });

  it("rejects an outcome outside the enum", async () => {
    expect(
      await sqlState(insertLedgerRow("ledger-bad", "2027-02", "emailed")),
    ).toBe("22P02");
  });
});
