// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import {
  createBudgetForUser,
  deleteBudgetForUser,
  getBudgetsOverviewForUser,
  updateBudgetLimitForUser,
} from "../src/server/budgets.server.ts";
import {
  engineRequestSchema,
  evaluateBudgets,
  type BudgetEngine,
  type EngineRequest,
  type EngineResult,
} from "../src/server/budget-engine.server.ts";
import { checkBudgetAlerts } from "../src/server/budget-alerts.server.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";
import type { EmailMessage } from "../src/server/email.ts";

// Budget server logic, called the way budgets.functions.ts calls it: a
// user id plus input. The engine is always a fake, never the Python service.

const userA = "budgets-user-a";
const userB = "budgets-user-b";

/** Categories per user; tests take fresh ones so they never share rows. */
const CATEGORY_COUNT = 60;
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
    .delete(schema.budget_notifications)
    .where(inArray(schema.budget_notifications.user_id, [userA, userB]));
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

  it.each([
    "0",
    "-5",
    "abc",
    "",
    "20000000.01",
    "1.500,00",
    "1,500",
    "2k",
    "1e3",
    "0x10",
    "12abc34",
  ])("rejects the limit %j and stores nothing", async (limit) => {
    const result = await createBudgetForUser(userA, {
      categoryId: freshCategory(userA),
      limit,
    });

    expect(result).toMatchObject({
      error: expect.any(String),
      code: "invalid_limit",
    });
    expect(await budgetRows(userA)).toEqual([]);
  });

  it.each([
    ["150", 15000],
    ["150.5", 15050],
    ["150.50", 15050],
    ["1500.00", 150000],
  ])("stores the limit %j as the typed amount", async (limit, limitMinor) => {
    const result = await createBudgetForUser(userA, {
      categoryId: freshCategory(userA),
      limit,
    });

    expect(result).toMatchObject({ success: true, data: { limitMinor } });
    const rows = await budgetRows(userA);
    expect(rows).toHaveLength(1);
    expect(rows[0].limit_minor).toBe(limitMinor);
  });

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

  it.each(["1.500,00", "1,500", "2k", "1e3", "0x10", "12abc34"])(
    "the owner's update rejects the misread limit %j and changes nothing",
    async (limit) => {
      const before = await aBudget();

      const result = await updateBudgetLimitForUser(userA, {
        id: before.id,
        limit,
      });

      expect(result).toMatchObject({ code: "invalid_limit" });
      expect(await budgetRows(userA)).toEqual([before]);
    },
  );

  it("the owner's delete removes the budget", async () => {
    const before = await aBudget();

    expect(await deleteBudgetForUser(userA, { id: before.id })).toEqual({
      success: true,
    });
    expect(await budgetRows(userA)).toEqual([]);
  });

  // Job 004 security review, round 2: budget_notifications references
  // budgets, so a budget with ledger rows must still be deletable.
  async function seedLedger(budgetId: string) {
    const rows = [
      { month: "2026-10", outcome: "sent" as const },
      { month: "2026-11", outcome: "no_recipient" as const },
      { month: "2026-12", outcome: "suppressed" as const },
    ].map((r) => ({
      id: crypto.randomUUID(),
      user_id: userA,
      budget_id: budgetId,
      ...r,
    }));
    await db.insert(schema.budget_notifications).values(rows);
    return rows;
  }
  const ledgerRows = (budgetId: string) =>
    db
      .select()
      .from(schema.budget_notifications)
      .where(eq(schema.budget_notifications.budget_id, budgetId));

  it("the owner's delete removes a budget with ledger rows and its ledger rows", async () => {
    const before = await aBudget();
    await seedLedger(before.id);

    expect(await deleteBudgetForUser(userA, { id: before.id })).toEqual({
      success: true,
    });
    expect(await budgetRows(userA)).toEqual([]);
    expect(await ledgerRows(before.id)).toEqual([]);
  });

  it("deleting another user's budget with ledger rows keeps the budget and its ledger rows", async () => {
    const before = await aBudget();
    const seeded = await seedLedger(before.id);

    expect(await deleteBudgetForUser(userB, { id: before.id })).toMatchObject({
      error: expect.any(String),
    });
    expect(await budgetRows(userA)).toEqual([before]);
    expect(await ledgerRows(before.id)).toHaveLength(seeded.length);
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

// --- Overview -----------------------------------------------------------------

/** A fake engine that records every request and answers with `answer`. */
function recordingEngine(
  answer: (request: EngineRequest) => EngineResult | Promise<EngineResult>,
) {
  const calls: EngineRequest[] = [];
  const engine: BudgetEngine = async (request) => {
    calls.push(request);
    return answer(request);
  };
  return { engine, calls };
}

const throwingEngine = () =>
  recordingEngine(() => {
    throw new Error("engine exploded");
  });

/** Seed a user with a parent and a child category, each with a budget. */
async function seedOverviewUser(userId: string) {
  const parentId = crypto.randomUUID();
  const childId = crypto.randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    username: `${userId}-name`,
    email: `${userId}@example.com`,
    password_hash: "x",
  });
  await db.insert(schema.categories).values([
    { id: parentId, user_id: userId, name: "Home Sweet Home", color: "#112233" },
    {
      id: childId,
      user_id: userId,
      name: "Leaky Roof Repairs",
      color: "#445566",
      parent_id: parentId,
    },
  ]);
  const parent = await createBudgetForUser(userId, {
    categoryId: parentId,
    limit: "200.00",
  });
  const child = await createBudgetForUser(userId, {
    categoryId: childId,
    limit: "50.00",
  });
  if (!("success" in parent) || !("success" in child)) {
    throw new Error("seed failed");
  }
  return {
    parentId,
    childId,
    parentBudgetId: parent.data.id,
    childBudgetId: child.data.id,
  };
}

const DECEMBER_NOW = new Date("2026-12-31T23:30:00Z");

describe("budgets overview with the engine up", () => {
  const owner = "budgets-overview-owner";
  const stranger = "budgets-overview-stranger";
  const empty = "budgets-overview-empty";
  let seeded: Awaited<ReturnType<typeof seedOverviewUser>>;

  beforeAll(async () => {
    seeded = await seedOverviewUser(owner);
    await seedOverviewUser(stranger);
    await db.insert(schema.users).values({
      id: empty,
      username: empty,
      password_hash: "x",
    });
  });

  afterAll(async () => {
    for (const id of [owner, stranger, empty]) await hardDeleteUser(id);
  });

  it("joins category names, colors and limits with the engine's figures", async () => {
    const { engine, calls } = recordingEngine((request) => ({
      ok: true,
      response: {
        contract_version: 1,
        month: request.month,
        results: [
          {
            budget_id: seeded.parentBudgetId,
            limit_minor: 20000,
            spent_minor: 21000,
            remaining_minor: -1000,
            status: "over",
            notify: true,
          },
          {
            budget_id: seeded.childBudgetId,
            limit_minor: 5000,
            spent_minor: 3000,
            remaining_minor: 2000,
            status: "within",
            notify: false,
          },
        ],
      },
    }));

    const overview = await getBudgetsOverviewForUser(owner, {
      engine,
      now: DECEMBER_NOW,
    });

    expect(overview).toEqual({
      month: "2026-12",
      engineAvailable: true,
      budgets: [
        {
          id: seeded.parentBudgetId,
          categoryId: seeded.parentId,
          categoryName: "Home Sweet Home",
          categoryColor: "#112233",
          limitMinor: 20000,
          spentMinor: 21000,
          remainingMinor: -1000,
          status: "over",
        },
        {
          id: seeded.childBudgetId,
          categoryId: seeded.childId,
          categoryName: "Leaky Roof Repairs",
          categoryColor: "#445566",
          limitMinor: 5000,
          spentMinor: 3000,
          remainingMinor: 2000,
          status: "within",
        },
      ],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].month).toBe("2026-12");
    expect(calls[0].budgets.map((b) => b.id)).toEqual([
      seeded.parentBudgetId,
      seeded.childBudgetId,
    ]);
  });

  it("a user with no budgets gets an empty list and no engine call", async () => {
    const { engine, calls } = throwingEngine();

    const overview = await getBudgetsOverviewForUser(empty, {
      engine,
      now: DECEMBER_NOW,
    });

    expect(overview).toEqual({
      month: "2026-12",
      engineAvailable: true,
      budgets: [],
    });
    expect(calls).toHaveLength(0);
  });
});

describe("budgets overview with the engine down or slow", () => {
  const owner = "budgets-down-owner";
  let seeded: Awaited<ReturnType<typeof seedOverviewUser>>;

  beforeAll(async () => {
    seeded = await seedOverviewUser(owner);
  });

  afterAll(() => hardDeleteUser(owner));

  const hangingFetch: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal?.reason),
      );
    });

  const engines: [string, () => BudgetEngine][] = [
    ["an engine that throws", () => throwingEngine().engine],
    ["an engine that is unavailable", () => async () => ({ ok: false })],
    [
      "the real client with a fetch that hangs past the timeout",
      () => (request) =>
        evaluateBudgets(request, {
          fetch: hangingFetch,
          baseUrl: "http://engine.test",
          timeoutMs: 50,
        }),
    ],
  ];

  it.each(engines)(
    "%s: limits are shown, figures are null, engineAvailable is false",
    async (_name, makeEngine) => {
      const overview = await getBudgetsOverviewForUser(owner, {
        engine: makeEngine(),
        now: DECEMBER_NOW,
      });

      expect(overview).toEqual({
        month: "2026-12",
        engineAvailable: false,
        budgets: [
          expect.objectContaining({
            id: seeded.parentBudgetId,
            limitMinor: 20000,
            spentMinor: null,
            remainingMinor: null,
            status: null,
          }),
          expect.objectContaining({
            id: seeded.childBudgetId,
            limitMinor: 5000,
            spentMinor: null,
            remainingMinor: null,
            status: null,
          }),
        ],
      });
    },
  );

  it("create and a lowering update ask the engine for suppression, delete does not, and all succeed when it throws", async () => {
    const { engine, calls } = throwingEngine();
    const categoryId = crypto.randomUUID();
    await db
      .insert(schema.categories)
      .values({ id: categoryId, user_id: owner, name: "Fun" });

    const created = await createBudgetForUser(
      owner,
      { categoryId, limit: "10" },
      { engine },
    );
    expect(created).toMatchObject({ success: true });
    if (!("success" in created)) return;
    expect(
      await updateBudgetLimitForUser(
        owner,
        { id: created.data.id, limit: "5" },
        { engine },
      ),
    ).toMatchObject({ success: true });
    // Spec AC10 (job 004): create and a lowering update each ask the engine
    // whether the written budget is already over; delete never does. (Job
    // 009: a raise or an unchanged save does not ask.)
    expect(calls).toHaveLength(2);
    // No budget is over (the engine threw), so no ledger row is written.
    expect(
      await db
        .select()
        .from(schema.budget_notifications)
        .where(eq(schema.budget_notifications.budget_id, created.data.id)),
    ).toEqual([]);
    expect(
      await deleteBudgetForUser(owner, { id: created.data.id }, { engine }),
    ).toEqual({ success: true });
    expect(calls).toHaveLength(2);
  });
});

// --- Limit changes while over (issue #9, review finding C1) ------------------

/** A fake engine that computes spent and status from the request the way
 * the real engine does for a single top-level category, and counts calls. */
function computingEngine() {
  return recordingEngine((request) => {
    const [year, month] = request.month.split("-").map(Number);
    return {
      ok: true,
      response: {
        contract_version: 1,
        month: request.month,
        results: request.budgets.map((budget) => {
          const spent = request.transactions
            .filter((t) => {
              const [y, m] = t.date.split("-").map(Number);
              return (
                t.category_id === budget.category_id &&
                t.amount_minor < 0 &&
                y === year &&
                m === month
              );
            })
            .reduce((sum, t) => sum - t.amount_minor, 0);
          const over = spent > budget.limit_minor;
          return {
            budget_id: budget.id,
            limit_minor: budget.limit_minor,
            spent_minor: spent,
            remaining_minor: budget.limit_minor - spent,
            status: over ? ("over" as const) : ("within" as const),
            notify: over && !request.notified_budget_ids.includes(budget.id),
          };
        }),
      },
    };
  });
}

function emailSink() {
  const sent: EmailMessage[] = [];
  return {
    sent,
    sendEmail: async (message: EmailMessage) => {
      sent.push(message);
    },
  };
}

describe("changing the limit of a budget that is over", () => {
  const seeded: string[] = [];

  afterEach(async () => {
    while (seeded.length > 0) await hardDeleteUser(seeded.pop()!);
  });

  /** A user with a verified email and one budget whose month's spending
   * (90.00 + 20.00) is 110.00. No ledger row yet. */
  async function overBudget(limitMinor = 10_000) {
    const userId = `budgets-over-${crypto.randomUUID()}`;
    seeded.push(userId);
    const categoryId = `${userId}-cat`;
    const accountId = `${userId}-acc`;
    const budgetId = `${userId}-budget`;
    await db.insert(schema.users).values({
      id: userId,
      username: userId,
      email: `${userId}@example.com`,
      email_verified_at: new Date(),
      password_hash: "x",
    });
    await db
      .insert(schema.categories)
      .values({ id: categoryId, user_id: userId, name: "Groceries" });
    await db
      .insert(schema.accounts)
      .values({ id: accountId, user_id: userId, name: "Main" });
    await db.insert(schema.transactions).values(
      [
        { date: "2026-12-05", amount_minor: -9_000 },
        { date: "2026-12-06", amount_minor: -2_000 },
      ].map((t) => ({
        id: crypto.randomUUID(),
        user_id: userId,
        account_id: accountId,
        category_id: categoryId,
        ...t,
      })),
    );
    await db.insert(schema.budgets).values({
      id: budgetId,
      user_id: userId,
      category_id: categoryId,
      limit_minor: limitMinor,
    });
    return { userId, budgetId };
  }

  const ledgerOf = (budgetId: string) =>
    db
      .select()
      .from(schema.budget_notifications)
      .where(eq(schema.budget_notifications.budget_id, budgetId));

  it("raising the limit while still over keeps the month's email", async () => {
    const { userId, budgetId } = await overBudget();
    const { engine } = computingEngine();

    const result = await updateBudgetLimitForUser(
      userId,
      { id: budgetId, limit: "105.00" },
      { engine, now: DECEMBER_NOW },
    );

    expect(result).toMatchObject({ success: true, data: { limitMinor: 10500 } });
    expect(await ledgerOf(budgetId)).toEqual([]);

    const mail = emailSink();
    await checkBudgetAlerts(userId, {
      engine,
      now: DECEMBER_NOW,
      sendEmail: mail.sendEmail,
    });
    expect(mail.sent).toHaveLength(1);
    expect((await ledgerOf(budgetId)).map((r) => r.outcome)).toEqual(["sent"]);
  });

  it("saving the limit unchanged while over keeps the month's email", async () => {
    const { userId, budgetId } = await overBudget();
    const { engine } = computingEngine();

    const result = await updateBudgetLimitForUser(
      userId,
      { id: budgetId, limit: "100.00" },
      { engine, now: DECEMBER_NOW },
    );

    expect(result).toMatchObject({ success: true, data: { limitMinor: 10000 } });
    expect(await ledgerOf(budgetId)).toEqual([]);

    const mail = emailSink();
    await checkBudgetAlerts(userId, {
      engine,
      now: DECEMBER_NOW,
      sendEmail: mail.sendEmail,
    });
    expect(mail.sent).toHaveLength(1);
    expect((await ledgerOf(budgetId)).map((r) => r.outcome)).toEqual(["sent"]);
  });

  it("lowering the limit while over suppresses the month's email", async () => {
    const { userId, budgetId } = await overBudget();
    const { engine } = computingEngine();

    const result = await updateBudgetLimitForUser(
      userId,
      { id: budgetId, limit: "95.00" },
      { engine, now: DECEMBER_NOW },
    );

    expect(result).toMatchObject({ success: true, data: { limitMinor: 9500 } });
    expect((await ledgerOf(budgetId)).map((r) => r.outcome)).toEqual([
      "suppressed",
    ]);

    const mail = emailSink();
    await checkBudgetAlerts(userId, {
      engine,
      now: DECEMBER_NOW,
      sendEmail: mail.sendEmail,
    });
    expect(mail.sent).toEqual([]);
    expect((await ledgerOf(budgetId)).map((r) => r.outcome)).toEqual([
      "suppressed",
    ]);
  });

  it("lowering the limit to one the spending is still within writes no ledger row", async () => {
    // Limit 200.00 against 110.00 spent, lowered to 150.00: still within.
    const { userId, budgetId } = await overBudget(20_000);
    const { engine, calls } = computingEngine();

    const result = await updateBudgetLimitForUser(
      userId,
      { id: budgetId, limit: "150.00" },
      { engine, now: DECEMBER_NOW },
    );

    expect(result).toMatchObject({ success: true, data: { limitMinor: 15000 } });
    expect(calls).toHaveLength(1);
    expect(await ledgerOf(budgetId)).toEqual([]);
  });

  it.each([
    ["a raise", 0, "105.00"],
    ["an unchanged save", 0, "100.00"],
    ["a lowering", 1, "95.00"],
  ])("%s while over asks the engine %i time(s)", async (_name, expectedCalls, limit) => {
    const { userId, budgetId } = await overBudget();
    const { engine, calls } = computingEngine();

    await updateBudgetLimitForUser(
      userId,
      { id: budgetId, limit },
      { engine, now: DECEMBER_NOW },
    );

    expect(calls).toHaveLength(expectedCalls);
  });
});

describe("no personal identifiers in the engine request", () => {
  const userId = "budgets-pii-user";
  const secrets = {
    username: "budgets-pii-user-name",
    email: "budgets-pii-user@example.com",
    accountId: crypto.randomUUID(),
    accountName: "Secret Savings Account",
    description: "Dinner at Chez Confidential",
  };

  beforeAll(async () => {
    const { parentId, childId } = await seedOverviewUser(userId);
    await db.insert(schema.accounts).values({
      id: secrets.accountId,
      user_id: userId,
      name: secrets.accountName,
    });
    await db.insert(schema.transactions).values([
      {
        id: crypto.randomUUID(),
        user_id: userId,
        account_id: secrets.accountId,
        date: "2026-12-03",
        amount_minor: -4200,
        category_id: childId,
        description: secrets.description,
      },
      {
        id: crypto.randomUUID(),
        user_id: userId,
        account_id: secrets.accountId,
        date: "2026-12-04",
        amount_minor: -1000,
        category_id: parentId,
        description: secrets.description,
      },
    ]);
  });

  afterAll(() => hardDeleteUser(userId));

  it("the request carries ids, amounts and dates only", async () => {
    const { engine, calls } = recordingEngine(() => ({ ok: false }));

    await getBudgetsOverviewForUser(userId, { engine, now: DECEMBER_NOW });

    expect(calls).toHaveLength(1);
    const serialized = JSON.stringify(calls[0]);
    for (const value of [
      userId,
      secrets.username,
      secrets.email,
      secrets.accountId,
      secrets.accountName,
      secrets.description,
      "Home Sweet Home",
      "Leaky Roof Repairs",
    ]) {
      expect(serialized).not.toContain(value);
    }
    expect(calls[0].transactions).toHaveLength(2);
    expect(engineRequestSchema.safeParse(calls[0]).error).toBe(undefined);
  });
});
