// Review-only race tests for budgets (branch review/races, never merged).
// Run on real Postgres:
//   REVIEW_DB=pg REVIEW_DATABASE_URL=postgres://... pnpm exec vitest run \
//     --config scripts/review/vitest.races.config.ts
// Without REVIEW_DB=pg the same file runs on in-memory PGlite, which runs one
// statement at a time and so cannot show a race.

import { afterEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../src/db/index.ts";
import {
  createBudgetForUser,
  getBudgetsOverviewForUser,
  updateBudgetLimitForUser,
} from "../../src/server/budgets.server.ts";
import { checkBudgetAlerts } from "../../src/server/budget-alerts.server.ts";
import type {
  BudgetEngine,
  EngineRequest,
  EngineResponse,
} from "../../src/server/budget-engine.server.ts";
import { deleteCategoryForUser } from "../../src/server/categories.server.ts";
import type { EmailMessage } from "../../src/server/email.ts";

const ATTEMPTS = 50;
const DECEMBER = new Date("2026-12-15T12:00:00Z");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- Fake engine: the rules of services/budget-engine/engine.py, in process.

function evaluate(request: EngineRequest): EngineResponse {
  const [year, month] = request.month.split("-").map(Number);
  const parentOf = new Map(request.categories.map((c) => [c.id, c.parent_id]));
  const totals = new Map<string, number>();
  for (const t of request.transactions) {
    const [y, m] = t.date.split("-").map(Number);
    if (t.amount_minor >= 0 || y !== year || m !== month) continue;
    if (t.category_id === null || !parentOf.has(t.category_id)) continue;
    const seen = new Set<string>();
    let current: string | null | undefined = t.category_id;
    while (current != null && parentOf.has(current) && !seen.has(current)) {
      seen.add(current);
      totals.set(current, (totals.get(current) ?? 0) - t.amount_minor);
      current = parentOf.get(current);
    }
  }
  const notified = new Set(request.notified_budget_ids);
  return {
    contract_version: 1,
    month: request.month,
    results: request.budgets.map((b) => {
      const spent = totals.get(b.category_id) ?? 0;
      const over = spent > b.limit_minor;
      return {
        budget_id: b.id,
        limit_minor: b.limit_minor,
        spent_minor: spent,
        remaining_minor: b.limit_minor - spent,
        status: over ? ("over" as const) : ("within" as const),
        notify: over && !notified.has(b.id),
      };
    }),
  };
}

/** A fake engine with a small random latency, like an HTTP round trip. */
function fakeEngine(onCall?: (request: EngineRequest) => void | Promise<void>) {
  const requests: EngineRequest[] = [];
  const engine: BudgetEngine = async (request) => {
    requests.push(request);
    await onCall?.(request);
    await sleep(Math.random() * 3);
    return { ok: true, response: evaluate(request) };
  };
  return { engine, requests };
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

// --- Seeding: every attempt gets its own user.

interface Seeded {
  userId: string;
  accountId: string;
  categoryIds: string[];
}

async function seedUser(categories = 4): Promise<Seeded> {
  const userId = `races-${crypto.randomUUID()}`;
  await db.insert(schema.users).values({
    id: userId,
    username: userId,
    email: `${userId}@example.com`,
    email_verified_at: new Date(),
    password_hash: "x",
  });
  const categoryIds = Array.from({ length: categories }, (_, n) => `${userId}-c${n}`);
  await db
    .insert(schema.categories)
    .values(categoryIds.map((id, n) => ({ id, user_id: userId, name: `Cat ${n}` })));
  const accountId = `${userId}-acc`;
  await db.insert(schema.accounts).values({ id: accountId, user_id: userId, name: "Main" });
  return { userId, accountId, categoryIds };
}

async function addBudget(userId: string, categoryId: string, limitMinor: number) {
  const id = `${categoryId}-budget`;
  await db.insert(schema.budgets).values({
    id,
    user_id: userId,
    category_id: categoryId,
    limit_minor: limitMinor,
  });
  return id;
}

/** What transactions.functions.ts createTransaction does: an autocommit
 * insert, then the alert check (awaited here so the test can count). */
async function writeTransaction(
  user: Seeded,
  categoryId: string,
  amountMinor: number,
  date: string,
  check: () => Promise<unknown>,
) {
  await db.insert(schema.transactions).values({
    id: crypto.randomUUID(),
    user_id: user.userId,
    account_id: user.accountId,
    date,
    amount_minor: amountMinor,
    category_id: categoryId,
  });
  await check();
}

async function budgetCount(userId: string) {
  return (await db.select().from(schema.budgets).where(eq(schema.budgets.user_id, userId))).length;
}

async function ledger(budgetId: string) {
  return db
    .select()
    .from(schema.budget_notifications)
    .where(eq(schema.budget_notifications.budget_id, budgetId));
}

/** Runs fn, returning the error instead of throwing: a thrown error from a
 * server function reaches the client as a 500. */
async function settle<T>(fn: () => Promise<T>) {
  try {
    return { value: await fn() };
  } catch (error) {
    return { thrown: error as Error & { code?: string } };
  }
}

afterEach(() => {
  vi.useRealTimers();
});

// -----------------------------------------------------------------------------

describe("1. parallel creates for a free user with 2 budgets", () => {
  it("never leaves more than 3 budgets", async () => {
    const overLimit: string[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const user = await seedUser(6);
      await addBudget(user.userId, user.categoryIds[0], 1000);
      await addBudget(user.userId, user.categoryIds[1], 1000);
      const { engine } = fakeEngine();
      const results = await Promise.all(
        [2, 3, 4, 5].map((n) =>
          settle(() =>
            createBudgetForUser(
              user.userId,
              { categoryId: user.categoryIds[n], limit: "10.00" },
              { engine, now: DECEMBER },
            ),
          ),
        ),
      );
      expect(results.every((r) => "value" in r)).toBe(true);
      const successes = results.filter((r) => r.value && "success" in r.value);
      const count = await budgetCount(user.userId);
      if (count > 3 || successes.length !== 1) overLimit.push(`${count}/${successes.length}`);
    }
    expect(overLimit).toEqual([]);
  });
});

describe("2. parallel creates for the same category", () => {
  it("one succeeds, the other gets budget_exists as a value, never a throw", async () => {
    const bad: unknown[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const user = await seedUser(2);
      const { engine } = fakeEngine();
      const input = { categoryId: user.categoryIds[0], limit: "10.00" };
      const results = await Promise.all([
        settle(() => createBudgetForUser(user.userId, input, { engine, now: DECEMBER })),
        settle(() => createBudgetForUser(user.userId, input, { engine, now: DECEMBER })),
      ]);
      const values = results.map((r) => r.value);
      const ok =
        results.every((r) => "value" in r) &&
        values.filter((v) => v && "success" in v).length === 1 &&
        values.some(
          (v) =>
            v &&
            "code" in v &&
            v.code === "budget_exists" &&
            v.error === "This category already has a budget.",
        ) &&
        (await budgetCount(user.userId)) === 1;
      if (!ok) bad.push(results.map((r) => r.value ?? r.thrown?.message));
    }
    expect(bad).toEqual([]);
  });
});

describe("3. two writes cross the limit at the same moment", () => {
  it("sends exactly one email and writes one ledger row", async () => {
    const bad: string[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const user = await seedUser(1);
      const cat = user.categoryIds[0];
      const budgetId = await addBudget(user.userId, cat, 10_000);
      await db.insert(schema.transactions).values({
        id: crypto.randomUUID(),
        user_id: user.userId,
        account_id: user.accountId,
        date: "2026-12-05",
        amount_minor: -9_000,
        category_id: cat,
      });
      const { engine } = fakeEngine();
      const mail = emailSink();
      const deps = { engine, now: DECEMBER, sendEmail: mail.sendEmail };
      // Each write alone crosses the limit (90 + 20 > 100).
      await Promise.all([
        writeTransaction(user, cat, -2_000, "2026-12-06", () =>
          checkBudgetAlerts(user.userId, deps),
        ),
        writeTransaction(user, cat, -2_000, "2026-12-07", () =>
          checkBudgetAlerts(user.userId, deps),
        ),
        // and a sweep pass for the same user at the same moment
        checkBudgetAlerts(user.userId, deps),
      ]);
      const rows = await ledger(budgetId);
      if (mail.sent.length !== 1 || rows.length !== 1 || rows[0].outcome !== "sent") {
        bad.push(`emails=${mail.sent.length} rows=${rows.map((r) => r.outcome).join(",")}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("4. a write crosses the limit while another write is committing", () => {
  it("two writes that are only over together still send one email (parallel)", async () => {
    const bad: string[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const user = await seedUser(1);
      const cat = user.categoryIds[0];
      const budgetId = await addBudget(user.userId, cat, 10_000);
      const { engine } = fakeEngine();
      const mail = emailSink();
      const deps = { engine, now: DECEMBER, sendEmail: mail.sendEmail };
      // 60 + 60 > 100, but each alone is within.
      await Promise.all([
        writeTransaction(user, cat, -6_000, "2026-12-06", () =>
          checkBudgetAlerts(user.userId, deps),
        ),
        writeTransaction(user, cat, -6_000, "2026-12-07", () =>
          checkBudgetAlerts(user.userId, deps),
        ),
      ]);
      const rows = await ledger(budgetId);
      if (mail.sent.length !== 1 || rows.length !== 1) {
        bad.push(`emails=${mail.sent.length} rows=${rows.length}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the first check read before the second write committed; the second write's check catches it", async () => {
    const user = await seedUser(1);
    const cat = user.categoryIds[0];
    const budgetId = await addBudget(user.userId, cat, 10_000);
    const mail = emailSink();
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    const first = fakeEngine(() => firstHeld);
    const second = fakeEngine();

    // Write 1 commits; its check has read the data and is waiting on the engine.
    await db.insert(schema.transactions).values({
      id: crypto.randomUUID(),
      user_id: user.userId,
      account_id: user.accountId,
      date: "2026-12-06",
      amount_minor: -6_000,
      category_id: cat,
    });
    const check1 = checkBudgetAlerts(user.userId, {
      engine: first.engine,
      now: DECEMBER,
      sendEmail: mail.sendEmail,
    });
    while (first.requests.length === 0) await sleep(1);
    // Write 2 commits after check 1's reads; its own check runs after its commit.
    await writeTransaction(user, cat, -6_000, "2026-12-07", () =>
      checkBudgetAlerts(user.userId, {
        engine: second.engine,
        now: DECEMBER,
        sendEmail: mail.sendEmail,
      }),
    );
    releaseFirst();
    await check1;

    expect(first.requests[0].transactions).toHaveLength(1);
    expect(second.requests[0].transactions).toHaveLength(2);
    expect(mail.sent).toHaveLength(1);
    expect((await ledger(budgetId)).map((r) => r.outcome)).toEqual(["sent"]);
  });

  it("a limit raise between the crossing write and its check suppresses the alert (deterministic)", async () => {
    const user = await seedUser(1);
    const cat = user.categoryIds[0];
    const budgetId = await addBudget(user.userId, cat, 10_000);
    const { engine } = fakeEngine();
    const mail = emailSink();
    await db.insert(schema.transactions).values({
      id: crypto.randomUUID(),
      user_id: user.userId,
      account_id: user.accountId,
      date: "2026-12-05",
      amount_minor: -9_000,
      category_id: cat,
    });
    // Spending write: 90 -> 110, over the 100 limit. Committed.
    await db.insert(schema.transactions).values({
      id: crypto.randomUUID(),
      user_id: user.userId,
      account_id: user.accountId,
      date: "2026-12-06",
      amount_minor: -2_000,
      category_id: cat,
    });
    // Before the write's fire-and-forget check runs, the user raises the
    // limit to 105. Still over, and the spending write is what crossed it.
    await updateBudgetLimitForUser(
      user.userId,
      { id: budgetId, limit: "105.00" },
      { engine, now: DECEMBER },
    );
    // The write's check, then the hourly sweep's check.
    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER, sendEmail: mail.sendEmail });
    await checkBudgetAlerts(user.userId, { engine, now: DECEMBER, sendEmail: mail.sendEmail });

    expect((await ledger(budgetId)).map((r) => r.outcome)).toEqual(["sent"]);
    expect(mail.sent).toHaveLength(1);
  });

  it("a limit raise racing the crossing write's check never loses the alert (parallel)", async () => {
    const lost: number[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const user = await seedUser(1);
      const cat = user.categoryIds[0];
      const budgetId = await addBudget(user.userId, cat, 10_000);
      await db.insert(schema.transactions).values({
        id: crypto.randomUUID(),
        user_id: user.userId,
        account_id: user.accountId,
        date: "2026-12-05",
        amount_minor: -9_000,
        category_id: cat,
      });
      const { engine } = fakeEngine();
      const mail = emailSink();
      await Promise.all([
        writeTransaction(user, cat, -2_000, "2026-12-06", () =>
          checkBudgetAlerts(user.userId, { engine, now: DECEMBER, sendEmail: mail.sendEmail }),
        ),
        updateBudgetLimitForUser(
          user.userId,
          { id: budgetId, limit: "105.00" },
          { engine, now: DECEMBER },
        ),
      ]);
      // the sweep afterwards
      await checkBudgetAlerts(user.userId, { engine, now: DECEMBER, sendEmail: mail.sendEmail });
      const rows = await ledger(budgetId);
      if (mail.sent.length !== 1) {
        lost.push(attempt);
        expect(rows.map((r) => r.outcome)).toEqual(["suppressed"]);
      }
    }
    console.log(`4/limit-raise race: alert lost in ${lost.length}/${ATTEMPTS} attempts`);
    expect(lost.length).toBe(0);
  });
});

describe("5. evaluation that starts at 23:59:59 and ends after midnight", () => {
  const BEFORE = new Date("2026-11-30T23:59:59.500Z");
  const AFTER = new Date("2026-12-01T00:00:01.000Z");

  async function seedNovemberOver() {
    const user = await seedUser(1);
    const cat = user.categoryIds[0];
    const budgetId = await addBudget(user.userId, cat, 10_000);
    await db.insert(schema.transactions).values({
      id: crypto.randomUUID(),
      user_id: user.userId,
      account_id: user.accountId,
      date: "2026-11-30",
      amount_minor: -12_000,
      category_id: cat,
    });
    return { user, budgetId };
  }

  it("the alert check uses November for the request, the ledger row and the email", async () => {
    const { user, budgetId } = await seedNovemberOver();
    vi.useFakeTimers({ toFake: ["Date"], now: BEFORE });
    const mail = emailSink();
    const { engine, requests } = fakeEngine(() => {
      vi.setSystemTime(AFTER);
    });

    await checkBudgetAlerts(user.userId, { engine, sendEmail: mail.sendEmail });

    expect(new Date().toISOString()).toBe(AFTER.toISOString());
    expect(requests.map((r) => r.month)).toEqual(["2026-11"]);
    expect((await ledger(budgetId)).map((r) => r.month)).toEqual(["2026-11"]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].text).toContain("2026-11");
  });

  it("the overview uses November for the month and the figures", async () => {
    const { user } = await seedNovemberOver();
    vi.useFakeTimers({ toFake: ["Date"], now: BEFORE });
    const { engine, requests } = fakeEngine(() => {
      vi.setSystemTime(AFTER);
    });

    const overview = await getBudgetsOverviewForUser(user.userId, { engine });

    expect(requests.map((r) => r.month)).toEqual(["2026-11"]);
    expect(overview.month).toBe("2026-11");
    expect(overview.budgets[0]).toMatchObject({ spentMinor: 12_000, status: "over" });
  });

  it("an engine-down check at 23:59:59 is retried by the sweep in November", async () => {
    const { user, budgetId } = await seedNovemberOver();
    vi.useFakeTimers({ toFake: ["Date"], now: BEFORE });
    const mail = emailSink();
    const down: BudgetEngine = async () => ({ ok: false });
    await checkBudgetAlerts(user.userId, { engine: down, sendEmail: mail.sendEmail });

    // The next hourly sweep runs checkBudgetAlerts(userId) for this user.
    vi.setSystemTime(new Date("2026-12-01T00:30:00Z"));
    const { engine, requests } = fakeEngine();
    await checkBudgetAlerts(user.userId, { engine, sendEmail: mail.sendEmail });

    console.log(`5/retry: sweep evaluated ${requests.map((r) => r.month).join(",")}`);
    expect((await ledger(budgetId)).map((r) => r.month)).toEqual(["2026-11"]);
    expect(mail.sent).toHaveLength(1);
  });
});

describe("6. category deleted while a budget on it is being created", () => {
  it("leaves no orphan and neither call throws", async () => {
    const outcomes = new Map<string, number>();
    const thrown: string[] = [];
    let orphans = 0;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const user = await seedUser(1);
      const cat = user.categoryIds[0];
      const { engine } = fakeEngine();
      const jitter = Math.random() * 4;
      const [create, del] = await Promise.all([
        settle(async () => {
          if (attempt % 2) await sleep(jitter);
          return createBudgetForUser(
            user.userId,
            { categoryId: cat, limit: "10.00" },
            { engine, now: DECEMBER },
          );
        }),
        settle(async () => {
          if (!(attempt % 2)) await sleep(jitter);
          return deleteCategoryForUser(user.userId, { id: cat });
        }),
      ]);
      const budgets = await db
        .select({ id: schema.budgets.id, cat: schema.categories.id })
        .from(schema.budgets)
        .leftJoin(schema.categories, eq(schema.categories.id, schema.budgets.category_id))
        .where(eq(schema.budgets.user_id, user.userId));
      orphans += budgets.filter((b) => b.cat === null).length;
      const catLeft = (
        await db
          .select()
          .from(schema.categories)
          .where(and(eq(schema.categories.id, cat), eq(schema.categories.user_id, user.userId)))
      ).length;
      const describe = (r: Awaited<ReturnType<typeof settle>>) =>
        r.thrown
          ? `THROW ${r.thrown.code ?? ""} ${(r.thrown as { cause?: { code?: string } }).cause?.code ?? ""}`.trim()
          : r.value && typeof r.value === "object" && "success" in r.value
            ? "ok"
            : `value:${(r.value as { code?: string; error?: string }).code ?? (r.value as { error?: string }).error}`;
      const key = `create=${describe(create)} | delete=${describe(del)} | budgets=${budgets.length} category=${catLeft}`;
      outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
      for (const r of [create, del]) if (r.thrown) thrown.push(r.thrown.message.slice(0, 160));
    }
    console.log("6/outcomes:\n" + [...outcomes].map(([k, n]) => `  ${n} x ${k}`).join("\n"));
    if (thrown.length) console.log("6/first error: " + thrown[0]);
    expect(orphans).toBe(0);
    expect(thrown.length).toBe(0);
  });
});
