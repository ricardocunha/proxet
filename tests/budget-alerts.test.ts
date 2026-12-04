// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { afterEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import {
  checkBudgetAlerts,
  runBudgetAlertSweep,
  scheduleBudgetAlertCheck,
} from "../src/server/budget-alerts.server.ts";
import type {
  BudgetEngine,
  EngineRequest,
  EngineResult,
} from "../src/server/budget-engine.server.ts";
import {
  createBudgetForUser,
  updateBudgetLimitForUser,
} from "../src/server/budgets.server.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";
import { getCapturedEmails } from "../src/server/email.ts";
import { env } from "../src/server/env.ts";

// The over-budget email: checkBudgetAlerts asks a fake budget engine which
// budgets have notify set, claims one ledger row per budget per month, and
// sends through the TEST_MODE email capture (or an injected sendEmail).

const DECEMBER = new Date("2026-12-15T12:00:00Z");

const seededUsers: string[] = [];

afterEach(async () => {
  while (seededUsers.length > 0) {
    await hardDeleteUser(seededUsers.pop()!);
  }
});

interface SeedOptions {
  /** false: the address is set but never verified. */
  verified?: boolean;
  /** false: the user has no email address at all. */
  withEmail?: boolean;
  /** false: the user has no budget. */
  withBudget?: boolean;
}

/** A user with one category ("Weekend Brunches"), one budget of 500.00 on it
 * and one transaction whose description must never reach an email. */
async function seedUser(options: SeedOptions = {}) {
  const { verified = true, withEmail = true, withBudget = true } = options;
  const userId = `alerts-${crypto.randomUUID()}`;
  const email = `${userId}@example.com`;
  const categoryId = `${userId}-cat`;
  const budgetId = `${userId}-budget`;
  seededUsers.push(userId);
  await db.insert(schema.users).values({
    id: userId,
    username: userId,
    email: withEmail ? email : null,
    email_verified_at: withEmail && verified ? new Date() : null,
    password_hash: "x",
  });
  await db.insert(schema.categories).values({
    id: categoryId,
    user_id: userId,
    name: "Weekend Brunches",
  });
  await db.insert(schema.accounts).values({
    id: `${userId}-acc`,
    user_id: userId,
    name: "Main",
  });
  await db.insert(schema.transactions).values({
    id: `${userId}-txn`,
    user_id: userId,
    account_id: `${userId}-acc`,
    date: "2026-12-05",
    amount_minor: -61234,
    description: "Secret Pancake Palace",
    category_id: categoryId,
  });
  if (withBudget) {
    await db.insert(schema.budgets).values({
      id: budgetId,
      user_id: userId,
      category_id: categoryId,
      limit_minor: 50000,
    });
  }
  return { userId, email, categoryId, budgetId };
}

type Verdict = { status: "over" | "within"; notify: boolean };

/** A fake engine that records every request. Every budget in the request
 * gets `verdict(budgetId, request)`; spent is 612.34 against a 500.00 limit
 * when over, 100.00 when within. */
function fakeEngine(
  verdict: (budgetId: string, request: EngineRequest) => Verdict = () => ({
    status: "over",
    notify: true,
  }),
) {
  const calls: EngineRequest[] = [];
  const engine: BudgetEngine = async (request) => {
    calls.push(structuredClone(request));
    return answer(request, verdict);
  };
  return { engine, calls };
}

function answer(
  request: EngineRequest,
  verdict: (budgetId: string, request: EngineRequest) => Verdict,
): EngineResult {
  return {
    ok: true,
    response: {
      contract_version: 1,
      month: request.month,
      results: request.budgets.map((budget) => {
        const { status, notify } = verdict(budget.id, request);
        const spent = status === "over" ? 61234 : 10000;
        return {
          budget_id: budget.id,
          limit_minor: budget.limit_minor,
          spent_minor: spent,
          remaining_minor: budget.limit_minor - spent,
          status,
          notify,
        };
      }),
    },
  };
}

async function ledgerRows(budgetId: string) {
  return db
    .select()
    .from(schema.budget_notifications)
    .where(eq(schema.budget_notifications.budget_id, budgetId));
}

async function ledgerRow(budgetId: string, month: string) {
  const rows = await db
    .select()
    .from(schema.budget_notifications)
    .where(
      and(
        eq(schema.budget_notifications.budget_id, budgetId),
        eq(schema.budget_notifications.month, month),
      ),
    );
  return rows[0];
}

describe("over-budget email", () => {
  it("emails a verified user once and records a sent ledger row for the month", async () => {
    const user = await seedUser();
    const { engine } = fakeEngine();

    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });

    expect(getCapturedEmails(user.email)).toHaveLength(1);
    const rows = await ledgerRows(user.budgetId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: user.userId,
      budget_id: user.budgetId,
      month: "2026-12",
      outcome: "sent",
    });
  });

  it("sends nothing and records nothing when the engine says notify: false", async () => {
    const user = await seedUser();
    const { engine } = fakeEngine(() => ({ status: "over", notify: false }));

    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });

    expect(getCapturedEmails(user.email)).toEqual([]);
    expect(await ledgerRows(user.budgetId)).toEqual([]);
  });

  it("sends nothing and records nothing when the budget is within", async () => {
    const user = await seedUser();
    const { engine } = fakeEngine(() => ({ status: "within", notify: false }));

    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });

    expect(getCapturedEmails(user.email)).toEqual([]);
    expect(await ledgerRow(user.budgetId, "2026-12")).toBeUndefined();
  });
});

describe("over-budget email content", () => {
  it("names the category, month, limit, spent, over amount, currency and the budgets link, and no description", async () => {
    const user = await seedUser();
    const { engine } = fakeEngine();

    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });

    const [email] = getCapturedEmails(user.email);
    expect(email.subject).toContain("Weekend Brunches");
    expect(email.text).toContain("Weekend Brunches");
    expect(email.text).toContain("2026-12");
    expect(email.text).toContain("500.00 PLN");
    expect(email.text).toContain("612.34 PLN");
    expect(email.text).toContain("112.34 PLN");
    expect(email.text).toContain(`${env.email.baseUrl}/budgets`);
    // UX review, round 2: the email says what the user can do next.
    expect(email.text).toContain("Raise the limit or review your spending");
    expect(email.text).not.toContain("Secret Pancake Palace");
    expect(email.subject).not.toContain("Secret Pancake Palace");
  });
});

describe("at most one email per budget per month", () => {
  it("a second check sends nothing new and tells the engine the budget was handled", async () => {
    const user = await seedUser();
    const { engine, calls } = fakeEngine((budgetId, request) => ({
      status: "over",
      notify: !request.notified_budget_ids.includes(budgetId),
    }));

    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });
    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });

    expect(getCapturedEmails(user.email)).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(calls[0].notified_budget_ids).toEqual([]);
    expect(calls[1].notified_budget_ids).toEqual([user.budgetId]);
  });

  it("two parallel checks against an engine that always says notify send one email", async () => {
    const user = await seedUser();
    const { engine } = fakeEngine();

    await Promise.all([
      checkBudgetAlerts(user.userId, { engine, now: DECEMBER }),
      checkBudgetAlerts(user.userId, { engine, now: DECEMBER }),
    ]);

    expect(getCapturedEmails(user.email)).toHaveLength(1);
    expect(await ledgerRows(user.budgetId)).toHaveLength(1);
  });
});

describe("monthly reset", () => {
  it("a December email does not block a January email for the same budget", async () => {
    const user = await seedUser();
    const { engine, calls } = fakeEngine();

    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });
    await checkBudgetAlerts(user.userId, {
      engine,
      now: new Date("2027-01-03T08:00:00Z"),
    });

    expect(getCapturedEmails(user.email)).toHaveLength(2);
    expect((await ledgerRow(user.budgetId, "2026-12"))?.outcome).toBe("sent");
    expect((await ledgerRow(user.budgetId, "2027-01"))?.outcome).toBe("sent");
    expect(calls[1].month).toBe("2027-01");
    expect(calls[1].notified_budget_ids).not.toContain(user.budgetId);
  });
});

describe("a user with no budgets", () => {
  it("resolves without calling the engine, sending or recording anything", async () => {
    const user = await seedUser({ withBudget: false });
    const { engine, calls } = fakeEngine();

    await expect(
      checkBudgetAlerts(user.userId, { engine, now: DECEMBER }),
    ).resolves.toBeDefined();

    expect(calls).toHaveLength(0);
    expect(getCapturedEmails(user.email)).toEqual([]);
    const rows = await db
      .select()
      .from(schema.budget_notifications)
      .where(eq(schema.budget_notifications.user_id, user.userId));
    expect(rows).toEqual([]);
  });
});

describe("no verified recipient", () => {
  it.each([
    ["an unverified email", { verified: false }],
    ["no email at all", { withEmail: false }],
  ] as const)(
    "a user with %s gets no email, a no_recipient row, and nothing on a later check",
    async (_label, options) => {
      const user = await seedUser(options);
      const sent: unknown[] = [];
      const sendEmail = async (message: unknown) => {
        sent.push(message);
      };
      const { engine } = fakeEngine();

      await checkBudgetAlerts(user.userId, { engine, now: DECEMBER, sendEmail });
      await checkBudgetAlerts(user.userId, { engine, now: DECEMBER, sendEmail });

      expect(sent).toEqual([]);
      expect(getCapturedEmails(user.email)).toEqual([]);
      const rows = await ledgerRows(user.budgetId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ month: "2026-12", outcome: "no_recipient" });
    },
  );
});

describe("send failure", () => {
  it("leaves no ledger row so a later check retries and sends once", async () => {
    const user = await seedUser();
    const { engine } = fakeEngine();
    const failingSend = async () => {
      throw new Error("mail provider down");
    };

    await expect(
      checkBudgetAlerts(user.userId, {
        engine,
        now: DECEMBER,
        sendEmail: failingSend,
      }),
    ).resolves.toBeDefined();
    expect(await ledgerRows(user.budgetId)).toEqual([]);

    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER });

    expect(getCapturedEmails(user.email)).toHaveLength(1);
    expect((await ledgerRow(user.budgetId, "2026-12"))?.outcome).toBe("sent");
  });
});

describe("engine unavailable", () => {
  const downEngine: BudgetEngine = async () => ({ ok: false });
  const throwingEngine: BudgetEngine = async () => {
    throw new Error("engine exploded");
  };

  it.each([
    ["returns { ok: false }", downEngine],
    ["throws", throwingEngine],
  ] as const)(
    "when the engine %s, the check resolves with nothing sent or recorded, and a later healthy check sends",
    async (_label, brokenEngine) => {
      const user = await seedUser();

      const summary = await checkBudgetAlerts(user.userId, {
        engine: brokenEngine,
        now: DECEMBER,
      });

      expect(summary.engineAvailable).toBe(false);
      expect(getCapturedEmails(user.email)).toEqual([]);
      expect(await ledgerRows(user.budgetId)).toEqual([]);

      await checkBudgetAlerts(user.userId, {
        engine: fakeEngine().engine,
        now: DECEMBER,
      });

      expect(getCapturedEmails(user.email)).toHaveLength(1);
    },
  );
});

describe("logging", () => {
  /** A logger that records every call, serializing errors the way pino does
   * (name, message, stack), so a leak inside an error message is caught. */
  function capturingLogger() {
    const lines: string[] = [];
    const record =
      (level: string) =>
      (...args: unknown[]) => {
        lines.push(
          JSON.stringify([level, ...args], (_key, value) =>
            value instanceof Error
              ? { name: value.name, message: value.message, stack: value.stack }
              : value,
          ),
        );
      };
    return {
      lines,
      logger: { info: record("info"), warn: record("warn"), error: record("error") },
    };
  }

  it("carries ids, the month and counts only: no address, category, subject or amounts", async () => {
    const { lines, logger } = capturingLogger();
    const sentOk = await seedUser();
    const engineDown = await seedUser();
    const sendFails = await seedUser();
    const { engine } = fakeEngine();

    await checkBudgetAlerts(sentOk.userId, { engine, now: DECEMBER, logger });
    await checkBudgetAlerts(engineDown.userId, {
      engine: async () => ({ ok: false }),
      now: DECEMBER,
      logger,
    });
    await checkBudgetAlerts(sendFails.userId, {
      engine,
      now: DECEMBER,
      logger,
      // A provider error that echoes the message back, as some APIs do.
      sendEmail: async (message) => {
        throw new Error(`rejected ${message.to}: ${message.subject} ${message.text}`);
      },
    });

    const [email] = getCapturedEmails(sentOk.email);
    expect(lines.some((line) => line.includes(engineDown.userId))).toBe(true);
    expect(lines.some((line) => line.includes(sendFails.budgetId))).toBe(true);
    const forbidden = [
      sentOk.email,
      engineDown.email,
      sendFails.email,
      "Weekend Brunches",
      email.subject,
      "500.00",
      "612.34",
      "112.34",
      "limit_minor",
      "spent_minor",
      "remaining_minor",
      "amount_minor",
    ];
    for (const line of lines) {
      for (const needle of forbidden) {
        expect.soft(line).not.toContain(needle);
      }
    }
  });
});

describe("scheduling from a write", () => {
  it("returns undefined at once and the email arrives after the engine answers", async () => {
    const user = await seedUser();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { engine: answering } = fakeEngine();
    const gatedEngine: BudgetEngine = async (request) => {
      await released;
      return answering(request);
    };

    const returned = scheduleBudgetAlertCheck(user.userId, {
      engine: gatedEngine,
      now: DECEMBER,
    });

    expect(returned).toBeUndefined();
    expect(getCapturedEmails(user.email)).toEqual([]);
    release();
    await vi.waitFor(() => {
      expect(getCapturedEmails(user.email)).toHaveLength(1);
    });
  });

  it("a failing check never becomes an unhandled rejection and is logged", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const errors: unknown[][] = [];
    const logger = {
      info: () => {},
      warn: () => {},
      error: (...args: unknown[]) => {
        errors.push(args);
      },
    };
    const brokenDb = new Proxy(
      {},
      {
        get() {
          throw new Error("database is gone");
        },
      },
    ) as typeof db;

    try {
      expect(
        scheduleBudgetAlertCheck("alerts-broken-db-user", {
          db: brokenDb,
          engine: fakeEngine().engine,
          logger,
        }),
      ).toBeUndefined();
      await vi.waitFor(() => {
        expect(errors).toHaveLength(1);
      });
      // Give a stray rejection a macrotask to surface.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(JSON.stringify(errors[0])).toContain("alerts-broken-db-user");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("hourly sweep", () => {
  // Each test file has its own in-memory database and afterEach removes
  // this file's users, so the sweep sees only the users seeded here.
  const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };

  it("checks the two users with budgets, skips the one without, and a second sweep sends nothing new", async () => {
    const first = await seedUser();
    const second = await seedUser();
    const noBudget = await seedUser({ withBudget: false });
    const { engine, calls } = fakeEngine();

    const summary = await runBudgetAlertSweep({
      engine,
      now: DECEMBER,
      logger: quietLogger,
    });

    expect(summary.users).toBe(2);
    expect(calls.map((r) => r.budgets.map((b) => b.id)).sort()).toEqual(
      [[first.budgetId], [second.budgetId]].sort(),
    );
    expect(getCapturedEmails(first.email)).toHaveLength(1);
    expect(getCapturedEmails(second.email)).toHaveLength(1);
    expect(getCapturedEmails(noBudget.email)).toEqual([]);

    await runBudgetAlertSweep({ engine, now: DECEMBER, logger: quietLogger });

    expect(getCapturedEmails(first.email)).toHaveLength(1);
    expect(getCapturedEmails(second.email)).toHaveLength(1);
  });

  it("when one user's engine call throws, the other user still gets the email", async () => {
    const broken = await seedUser();
    const healthy = await seedUser();
    const { engine: answering } = fakeEngine();
    const engine: BudgetEngine = async (request) => {
      if (request.budgets.some((b) => b.id === broken.budgetId)) {
        throw new Error("engine exploded for this user");
      }
      return answering(request);
    };

    const summary = await runBudgetAlertSweep({
      engine,
      now: DECEMBER,
      logger: quietLogger,
    });

    expect(summary.users).toBe(2);
    expect(getCapturedEmails(broken.email)).toEqual([]);
    expect(getCapturedEmails(healthy.email)).toHaveLength(1);
  });

  it("when one user's check rejects, the error is logged and the sweep moves on", async () => {
    const broken = await seedUser();
    const healthy = await seedUser();
    const errors: string[] = [];
    const logger = {
      ...quietLogger,
      error: (...args: unknown[]) => {
        errors.push(JSON.stringify(args));
      },
    };
    const { engine: answering } = fakeEngine();
    // For the broken user the engine names a budget that no longer exists
    // (deleted mid-check), so the ledger insert fails on its foreign key.
    const engine: BudgetEngine = async (request) => {
      const result = await answering(request);
      if (request.budgets.some((b) => b.id === broken.budgetId) && result.ok) {
        result.response.results[0].budget_id = "deleted-budget";
      }
      return result;
    };

    const summary = await runBudgetAlertSweep({ engine, now: DECEMBER, logger });

    expect(summary.users).toBe(2);
    expect(getCapturedEmails(healthy.email)).toHaveLength(1);
    expect(errors.some((line) => line.includes(broken.userId))).toBe(true);
  });
});

describe("budget writes suppress, never send", () => {
  const overEngine = () => fakeEngine(() => ({ status: "over", notify: true }));
  const withinEngine = () =>
    fakeEngine(() => ({ status: "within", notify: false }));

  async function createdBudget(
    user: Awaited<ReturnType<typeof seedUser>>,
    engine: BudgetEngine,
  ) {
    const result = await createBudgetForUser(
      user.userId,
      { categoryId: user.categoryId, limit: "500.00" },
      { engine, now: DECEMBER },
    );
    if (!("success" in result)) throw new Error("create failed");
    return result.data.id;
  }

  it("creating a budget that is already over writes suppressed and sends nothing, then or later", async () => {
    const user = await seedUser({ withBudget: false });

    const budgetId = await createdBudget(user, overEngine().engine);

    expect(getCapturedEmails(user.email)).toEqual([]);
    expect((await ledgerRow(budgetId, "2026-12"))?.outcome).toBe("suppressed");

    // Even an engine that ignores notified_budget_ids cannot get past it.
    await checkBudgetAlerts(user.userId, {
      engine: overEngine().engine,
      now: DECEMBER,
    });
    expect(getCapturedEmails(user.email)).toEqual([]);
    expect(await ledgerRows(budgetId)).toHaveLength(1);
  });

  it("lowering a limit so the budget is over writes suppressed and sends nothing", async () => {
    const user = await seedUser({ withBudget: false });
    const budgetId = await createdBudget(user, withinEngine().engine);

    const result = await updateBudgetLimitForUser(
      user.userId,
      { id: budgetId, limit: "100.00" },
      { engine: overEngine().engine, now: DECEMBER },
    );

    expect(result).toMatchObject({ success: true });
    expect(getCapturedEmails(user.email)).toEqual([]);
    expect((await ledgerRow(budgetId, "2026-12"))?.outcome).toBe("suppressed");
  });

  it("an update keeps an existing sent row as sent", async () => {
    const user = await seedUser();
    await checkBudgetAlerts(user.userId, {
      engine: overEngine().engine,
      now: DECEMBER,
    });
    expect((await ledgerRow(user.budgetId, "2026-12"))?.outcome).toBe("sent");

    await updateBudgetLimitForUser(
      user.userId,
      { id: user.budgetId, limit: "90.00" },
      { engine: overEngine().engine, now: DECEMBER },
    );

    const rows = await ledgerRows(user.budgetId);
    expect(rows).toHaveLength(1);
    expect(rows[0].outcome).toBe("sent");
    expect(getCapturedEmails(user.email)).toHaveLength(1);
  });

  it("a budget that is within gets no ledger row from a create or an update", async () => {
    const user = await seedUser({ withBudget: false });
    const budgetId = await createdBudget(user, withinEngine().engine);

    await updateBudgetLimitForUser(
      user.userId,
      { id: budgetId, limit: "900.00" },
      { engine: withinEngine().engine, now: DECEMBER },
    );

    expect(await ledgerRows(budgetId)).toEqual([]);
  });

  it("only the written budget is suppressed, not the user's other over budgets", async () => {
    const user = await seedUser();
    await db.insert(schema.categories).values({
      id: `${user.userId}-cat-2`,
      user_id: user.userId,
      name: "Late Night Tacos",
    });

    const result = await createBudgetForUser(
      user.userId,
      { categoryId: `${user.userId}-cat-2`, limit: "10.00" },
      { engine: overEngine().engine, now: DECEMBER },
    );

    expect(result).toMatchObject({ success: true });
    expect(await ledgerRows(user.budgetId)).toEqual([]);
  });

  it.each([
    ["returns { ok: false }", (async () => ({ ok: false })) as BudgetEngine],
    [
      "throws",
      (async () => {
        throw new Error("engine exploded");
      }) as BudgetEngine,
    ],
  ] as const)(
    "when the engine %s, create and update still succeed and write no ledger row",
    async (_label, brokenEngine) => {
      const user = await seedUser({ withBudget: false });

      const created = await createBudgetForUser(
        user.userId,
        { categoryId: user.categoryId, limit: "500.00" },
        { engine: brokenEngine, now: DECEMBER },
      );
      expect(created).toMatchObject({ success: true });
      if (!("success" in created)) return;
      const updated = await updateBudgetLimitForUser(
        user.userId,
        { id: created.data.id, limit: "100.00" },
        { engine: brokenEngine, now: DECEMBER },
      );

      expect(updated).toMatchObject({ success: true });
      expect(await ledgerRows(created.data.id)).toEqual([]);
      expect(getCapturedEmails(user.email)).toEqual([]);
    },
  );
});
