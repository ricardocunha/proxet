// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema, type Db } from "../src/db/index.ts";
import { createBudgetForUser } from "../src/server/budgets.server.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";

// The category of a budget being created disappears between the ownership
// check and the insert (a category delete that wins the race). The ownership
// check is stubbed to pass, so the insert hits the real budgets -> categories
// foreign key and Postgres raises 23503 inside the transaction.
vi.mock("../src/server/ownership.server.ts", () => ({
  ownedEntityExists: async () => true,
}));

const userId = "budgets-category-gone-user";
const engine = async () => ({ ok: false as const });

beforeAll(async () => {
  await db.insert(schema.users).values({
    id: userId,
    username: userId,
    password_hash: "x",
  });
});

afterAll(async () => {
  await hardDeleteUser(userId);
});

describe("create a budget whose category is gone", () => {
  it("returns not_found instead of throwing on the foreign-key violation", async () => {
    const result = await createBudgetForUser(
      userId,
      { categoryId: "budgets-category-gone-missing", limit: "10.00" },
      { engine },
    );

    expect(result).toEqual({ error: "Category not found", code: "not_found" });
    const rows = await db
      .select()
      .from(schema.budgets)
      .where(eq(schema.budgets.user_id, userId));
    expect(rows).toEqual([]);
  });

  it("returns not_found when the 23503 code sits on the error itself", async () => {
    const failing = {
      transaction: async () => {
        throw Object.assign(new Error("insert failed"), { code: "23503" });
      },
    } as unknown as Db;

    const result = await createBudgetForUser(
      userId,
      { categoryId: "any", limit: "10.00" },
      { db: failing, engine },
    );

    expect(result).toEqual({ error: "Category not found", code: "not_found" });
  });

  it("rethrows any other database error unchanged", async () => {
    const original = Object.assign(new Error("unique violation"), {
      cause: { code: "23505" },
    });
    const failing = {
      transaction: async () => {
        throw original;
      },
    } as unknown as Db;

    await expect(
      createBudgetForUser(
        userId,
        { categoryId: "any", limit: "10.00" },
        { db: failing, engine },
      ),
    ).rejects.toBe(original);
  });
});
