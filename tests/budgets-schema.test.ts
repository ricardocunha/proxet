// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";

// The budgets table enforces its own invariants, whatever the server code
// does: a positive limit, one budget per category per user, and a real
// category. Raw SQL so the constraints are tested at the database layer.

const userId = "budschema-user";
const categoryId = "budschema-cat";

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

function insertBudget(id: string, category: string, limitMinor: number) {
  return db.execute(
    sql`INSERT INTO budgets (id, user_id, category_id, limit_minor) VALUES (${id}, ${userId}, ${category}, ${limitMinor})`,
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
});

afterAll(async () => {
  await db.execute(sql`DELETE FROM budgets WHERE user_id = ${userId}`);
  await hardDeleteUser(userId);
});

describe("budgets table constraints", () => {
  it("accepts a positive limit with timestamps defaulted", async () => {
    await insertBudget("budschema-ok", categoryId, 1);
    const result = await db.execute(
      sql`SELECT limit_minor, created_at, updated_at FROM budgets WHERE id = 'budschema-ok'`,
    );
    const row = result.rows[0] as {
      limit_minor: number;
      created_at: unknown;
      updated_at: unknown;
    };
    expect(row.limit_minor).toBe(1);
    expect(row.created_at).not.toBeNull();
    expect(row.updated_at).not.toBeNull();
    await db.execute(sql`DELETE FROM budgets WHERE id = 'budschema-ok'`);
  });

  it("rejects a zero limit (check constraint)", async () => {
    expect(await sqlState(insertBudget("budschema-zero", categoryId, 0))).toBe(
      "23514",
    );
  });

  it("rejects a second budget for the same user and category (unique index)", async () => {
    await insertBudget("budschema-first", categoryId, 100);
    expect(
      await sqlState(insertBudget("budschema-second", categoryId, 200)),
    ).toBe("23505");
    await db.execute(sql`DELETE FROM budgets WHERE id = 'budschema-first'`);
  });

  it("rejects a category id that does not exist (foreign key)", async () => {
    expect(
      await sqlState(insertBudget("budschema-fk", "no-such-category", 100)),
    ).toBe("23503");
  });
});
