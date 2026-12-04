// @vitest-environment node
// Required: TanStack Start's import protection mocks server modules in jsdom (client) environment.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import {
  buildEngineRequest,
  engineRequestSchema,
  engineResponseSchema,
  type EngineRequest,
} from "../src/server/budget-engine.server.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";

// The shared contract cases are the source of truth for both sides of the
// engine boundary. The Python tests run them through the engine; here every
// case must parse with the TypeScript schemas, and the request builder must
// produce a case's request from matching database rows.

const casesDir = join(
  __dirname,
  "..",
  "contracts",
  "budget-engine",
  "v1",
  "cases",
);

interface ContractCase {
  name: string;
  request: unknown;
  status: number;
  response: unknown;
}

const cases = readdirSync(casesDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => ({
    file,
    contractCase: JSON.parse(
      readFileSync(join(casesDir, file), "utf8"),
    ) as ContractCase,
  }));

describe("contract cases parse with the TypeScript schemas", () => {
  it("finds every case in the directory", () => {
    expect(cases.length).toBeGreaterThanOrEqual(11);
  });

  it.each(cases)("$file", ({ contractCase }) => {
    if (contractCase.status === 200) {
      expect(engineRequestSchema.safeParse(contractCase.request).error).toBe(
        undefined,
      );
      expect(engineResponseSchema.safeParse(contractCase.response).error).toBe(
        undefined,
      );
    } else {
      expect(contractCase.status).toBe(422);
      expect(engineRequestSchema.safeParse(contractCase.request).success).toBe(
        false,
      );
    }
  });
});

describe("request builder matches a contract case", () => {
  const userId = "contract-user";
  const otherUser = "contract-other";
  const parentAndChild = cases.find(
    (c) => c.file === "parent-and-child-over.json",
  )!.contractCase.request as EngineRequest;

  beforeAll(async () => {
    for (const id of [userId, otherUser]) {
      await db.insert(schema.users).values({
        id,
        username: id,
        password_hash: "x",
      });
      await db.insert(schema.accounts).values({
        id: `${id}-acc`,
        user_id: id,
        name: "Main",
      });
    }
    await db.insert(schema.categories).values([
      { id: "c-home", user_id: userId, name: "Home" },
      { id: "c-repairs", user_id: userId, name: "Repairs", parent_id: "c-home" },
      { id: "contract-other-cat", user_id: otherUser, name: "Other" },
    ]);
    // Inserted one at a time so creation order is the case's budget order.
    await db.insert(schema.budgets).values({
      id: "b-home",
      user_id: userId,
      category_id: "c-home",
      limit_minor: 20000,
    });
    await db.insert(schema.budgets).values({
      id: "b-repairs",
      user_id: userId,
      category_id: "c-repairs",
      limit_minor: 5000,
    });
    await db.insert(schema.budgets).values({
      id: "contract-other-budget",
      user_id: otherUser,
      category_id: "contract-other-cat",
      limit_minor: 100,
    });
    await db.insert(schema.transactions).values([
      // The two rows of the case.
      {
        id: "contract-t1",
        user_id: userId,
        account_id: `${userId}-acc`,
        date: "2026-12-04",
        amount_minor: -6000,
        category_id: "c-repairs",
        description: "Plumber",
      },
      {
        id: "contract-t2",
        user_id: userId,
        account_id: `${userId}-acc`,
        date: "2026-12-08",
        amount_minor: -15000,
        category_id: "c-home",
      },
      // Rows the builder must leave out: uncategorized, previous month,
      // next month, and another user's row in the same month.
      {
        id: "contract-t3",
        user_id: userId,
        account_id: `${userId}-acc`,
        date: "2026-12-10",
        amount_minor: -999,
        category_id: null,
      },
      {
        id: "contract-t4",
        user_id: userId,
        account_id: `${userId}-acc`,
        date: "2026-11-30",
        amount_minor: -500,
        category_id: "c-home",
      },
      {
        id: "contract-t5",
        user_id: userId,
        account_id: `${userId}-acc`,
        date: "2027-01-01",
        amount_minor: -500,
        category_id: "c-home",
      },
      {
        id: "contract-t6",
        user_id: otherUser,
        account_id: `${otherUser}-acc`,
        date: "2026-12-05",
        amount_minor: -700,
        category_id: "contract-other-cat",
      },
    ]);
  });

  afterAll(async () => {
    for (const id of [userId, otherUser]) {
      await db.delete(schema.budgets).where(eq(schema.budgets.user_id, id));
      await hardDeleteUser(id);
    }
  });

  it("builds exactly the parent-and-child-over request", async () => {
    const built = await buildEngineRequest(userId, "2026-12", db);

    const byId = (a: { id: string }, b: { id: string }) =>
      a.id.localeCompare(b.id);
    const byDate = (a: { date: string }, b: { date: string }) =>
      a.date.localeCompare(b.date);
    expect({
      ...built,
      categories: [...built.categories].sort(byId),
      transactions: [...built.transactions].sort(byDate),
    }).toEqual({
      ...parentAndChild,
      categories: [...parentAndChild.categories].sort(byId),
      transactions: [...parentAndChild.transactions].sort(byDate),
    });
    // Budget order is kept as is: the engine answers in request order.
    expect(built.budgets).toEqual(parentAndChild.budgets);
  });
});
