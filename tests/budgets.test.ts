// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import {
  createBudgetForUser,
  deleteBudgetForUser,
  updateBudgetLimitForUser,
} from "../src/server/budgets.server.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";

// Budget server logic, called the way budgets.functions.ts calls it: a
// user id plus input. The engine is always a fake, never the Python service.

const userA = "budgets-user-a";
const userB = "budgets-user-b";

/** Categories per user; tests take fresh ones so they never share rows. */
const CATEGORY_COUNT = 40;
const categoryOf = (userId: string, n: number) => `${userId}-cat-${n}`;
let nextCategory = 0;
const freshCategory = (userId: string) =>
  categoryOf(userId, nextCategory++);

async function budgetRows(userId: string) {
  return db
    .select()
    .from(schema.budgets)
    .where(eq(schema.budgets.user_id, userId));
}

beforeAll(async () => {
  for (const userId of [userA, userB]) {
    await db.insert(schema.users).values({
      id: userId,
      username: userId,
      password_hash: "x",
    });
    await db.insert(schema.categories).values(
      Array.from({ length: CATEGORY_COUNT }, (_, n) => ({
        id: categoryOf(userId, n),
        user_id: userId,
        name: `Category ${n}`,
      })),
    );
  }
});

afterEach(async () => {
  await db
    .delete(schema.budgets)
    .where(inArray(schema.budgets.user_id, [userA, userB]));
  await db
    .delete(schema.subscriptions)
    .where(inArray(schema.subscriptions.user_id, [userA, userB]));
});

afterAll(async () => {
  await hardDeleteUser(userA);
  await hardDeleteUser(userB);
});

describe("create a budget", () => {
  it("stores the limit in minor units and returns the new budget", async () => {
    const categoryId = freshCategory(userA);
    const result = await createBudgetForUser(userA, {
      categoryId,
      limit: "12.34",
    });

    expect(result).toMatchObject({
      success: true,
      data: { categoryId, limitMinor: 1234 },
    });
    const rows = await budgetRows(userA);
    expect(rows).toHaveLength(1);
    expect(rows[0].limit_minor).toBe(1234);
    expect(rows[0].category_id).toBe(categoryId);
    if ("success" in result) expect(rows[0].id).toBe(result.data.id);
  });

  it.each(["0", "-5", "abc", "", "20000000.01"])(
    "rejects the limit %j and stores nothing",
    async (limit) => {
      const result = await createBudgetForUser(userA, {
        categoryId: freshCategory(userA),
        limit,
      });

      expect(result).toMatchObject({ error: expect.any(String) });
      expect(await budgetRows(userA)).toEqual([]);
    },
  );

  it("rejects a null limit and stores nothing", async () => {
    const result = await createBudgetForUser(userA, {
      categoryId: freshCategory(userA),
      limit: null as unknown as string,
    });

    expect(result).toMatchObject({ error: expect.any(String) });
    expect(await budgetRows(userA)).toEqual([]);
  });

  it("accepts the maximum limit of 20,000,000.00", async () => {
    const result = await createBudgetForUser(userA, {
      categoryId: freshCategory(userA),
      limit: "20000000.00",
    });

    expect(result).toMatchObject({ data: { limitMinor: 2_000_000_000 } });
  });
});

describe("one budget per category", () => {
  it("a second budget for the same category returns budget_exists and keeps one row", async () => {
    const categoryId = freshCategory(userA);
    await createBudgetForUser(userA, { categoryId, limit: "100" });

    const second = await createBudgetForUser(userA, {
      categoryId,
      limit: "200",
    });

    expect(second).toMatchObject({
      code: "budget_exists",
      error: expect.any(String),
    });
    const rows = await budgetRows(userA);
    expect(rows).toHaveLength(1);
    expect(rows[0].limit_minor).toBe(10000);
  });
});

describe("owner scoping", () => {
  async function aBudget() {
    const result = await createBudgetForUser(userA, {
      categoryId: freshCategory(userA),
      limit: "50",
    });
    if (!("success" in result)) throw new Error("seed failed");
    // Backdated, so a later update is visible in updated_at.
    const [row] = await db
      .update(schema.budgets)
      .set({
        created_at: new Date("2026-01-01T00:00:00Z"),
        updated_at: new Date("2026-01-01T00:00:00Z"),
      })
      .where(eq(schema.budgets.id, result.data.id))
      .returning();
    return row;
  }

  it("creating a budget on another user's category looks like a missing category", async () => {
    const onForeign = await createBudgetForUser(userB, {
      categoryId: freshCategory(userA),
      limit: "10",
    });
    const onMissing = await createBudgetForUser(userB, {
      categoryId: "no-such-category",
      limit: "10",
    });

    expect(onForeign).toMatchObject({ error: expect.any(String) });
    expect(onForeign).toEqual(onMissing);
    expect(await budgetRows(userB)).toEqual([]);
  });

  it("updating another user's budget looks like a missing budget and changes nothing", async () => {
    const before = await aBudget();

    const onForeign = await updateBudgetLimitForUser(userB, {
      id: before.id,
      limit: "999",
    });
    const onMissing = await updateBudgetLimitForUser(userB, {
      id: "no-such-budget",
      limit: "999",
    });

    expect(onForeign).toMatchObject({ error: expect.any(String) });
    expect(onForeign).toEqual(onMissing);
    expect(await budgetRows(userA)).toEqual([before]);
  });

  it("deleting another user's budget looks like a missing budget and changes nothing", async () => {
    const before = await aBudget();

    const onForeign = await deleteBudgetForUser(userB, { id: before.id });
    const onMissing = await deleteBudgetForUser(userB, {
      id: "no-such-budget",
    });

    expect(onForeign).toMatchObject({ error: expect.any(String) });
    expect(onForeign).toEqual(onMissing);
    expect(await budgetRows(userA)).toEqual([before]);
  });

  it("the owner's update changes the limit and updated_at", async () => {
    const before = await aBudget();

    const result = await updateBudgetLimitForUser(userA, {
      id: before.id,
      limit: "75.50",
    });

    expect(result).toMatchObject({
      success: true,
      data: { id: before.id, limitMinor: 7550 },
    });
    const [after] = await budgetRows(userA);
    expect(after.limit_minor).toBe(7550);
    expect(after.updated_at.getTime()).toBeGreaterThan(
      before.updated_at.getTime(),
    );
    expect(after.created_at).toEqual(before.created_at);
  });

  it("the owner's update rejects an invalid limit and changes nothing", async () => {
    const before = await aBudget();

    const result = await updateBudgetLimitForUser(userA, {
      id: before.id,
      limit: "0",
    });

    expect(result).toMatchObject({ error: expect.any(String) });
    expect(await budgetRows(userA)).toEqual([before]);
  });

  it("the owner's delete removes the budget", async () => {
    const before = await aBudget();

    expect(await deleteBudgetForUser(userA, { id: before.id })).toEqual({
      success: true,
    });
    expect(await budgetRows(userA)).toEqual([]);
  });
});

describe("free-plan budget limit", () => {
  const setPlan = (userId: string, plan: "free" | "pro", status: string) =>
    db
      .insert(schema.subscriptions)
      .values({ user_id: userId, plan, status })
      .onConflictDoUpdate({
        target: schema.subscriptions.user_id,
        set: { plan, status },
      });

  async function createMany(userId: string, count: number) {
    const results = [];
    for (let i = 0; i < count; i++) {
      results.push(
        await createBudgetForUser(userId, {
          categoryId: freshCategory(userId),
          limit: "100",
        }),
      );
    }
    return results;
  }

  it("a free user with 3 budgets is blocked on the 4th and nothing is written", async () => {
    const firstThree = await createMany(userA, 3);
    expect(firstThree.every((r) => "success" in r)).toBe(true);

    const fourth = await createBudgetForUser(userA, {
      categoryId: freshCategory(userA),
      limit: "100",
    });

    expect(fourth).toMatchObject({
      code: "budget_limit_reached",
      limit: 3,
      error: expect.any(String),
    });
    expect(await budgetRows(userA)).toHaveLength(3);
  });

  it("a pro user can create a 4th and a 5th budget", async () => {
    await setPlan(userA, "pro", "active");

    const results = await createMany(userA, 5);

    expect(results.every((r) => "success" in r)).toBe(true);
    expect(await budgetRows(userA)).toHaveLength(5);
  });

  it("after a downgrade, existing budgets stay and the next create is blocked", async () => {
    await setPlan(userA, "pro", "active");
    await createMany(userA, 4);

    await setPlan(userA, "free", "canceled");
    const next = await createBudgetForUser(userA, {
      categoryId: freshCategory(userA),
      limit: "100",
    });

    expect(next).toMatchObject({ code: "budget_limit_reached", limit: 3 });
    expect(await budgetRows(userA)).toHaveLength(4);
  });
});

describe("no race past the free limit", () => {
  it("3 parallel creates with 2 budgets left: exactly 1 succeeds", async () => {
    for (let i = 0; i < 2; i++) {
      await createBudgetForUser(userA, {
        categoryId: freshCategory(userA),
        limit: "100",
      });
    }

    const results = await Promise.all(
      [0, 1, 2].map(() =>
        createBudgetForUser(userA, {
          categoryId: freshCategory(userA),
          limit: "100",
        }),
      ),
    );

    expect(results.filter((r) => "success" in r)).toHaveLength(1);
    expect(
      results.filter(
        (r) => "code" in r && r.code === "budget_limit_reached",
      ),
    ).toHaveLength(2);
    expect(await budgetRows(userA)).toHaveLength(3);
  });
});
