// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "../src/db/index.ts";
import { deleteCategoryForUser } from "../src/server/categories.server.ts";
import { hardDeleteUser } from "../src/server/compliance.server.ts";

const owner = "catdel-owner";
const other = "catdel-other";

const ids = {
  parent: "catdel-parent",
  child: "catdel-child",
  grandchild: "catdel-grandchild",
  sibling: "catdel-sibling",
  account: "catdel-acc",
  txn: "catdel-txn",
  rule: "catdel-rule",
  receipt: "catdel-rcpt",
  item: "catdel-item",
  otherCategory: "catdel-other-cat",
  otherRule: "catdel-other-rule",
};

const budgetIds = {
  parent: "catdel-budget-parent",
  child: "catdel-budget-child",
  grandchild: "catdel-budget-grandchild",
  sibling: "catdel-budget-sibling",
  other: "catdel-budget-other",
};

/** One ledger row per budget, keyed like budgetIds. */
const ledgerIds = {
  parent: "catdel-ledger-parent",
  child: "catdel-ledger-child",
  grandchild: "catdel-ledger-grandchild",
  sibling: "catdel-ledger-sibling",
  other: "catdel-ledger-other",
};

async function seed() {
  for (const userId of [owner, other]) {
    await db.insert(schema.users).values({
      id: userId,
      username: userId,
      password_hash: "x",
    });
  }
  await db.insert(schema.categories).values([
    { id: ids.parent, user_id: owner, name: "Groceries" },
    { id: ids.child, user_id: owner, name: "Vegetables", parent_id: ids.parent },
    {
      id: ids.grandchild,
      user_id: owner,
      name: "Organic",
      parent_id: ids.child,
    },
    { id: ids.sibling, user_id: owner, name: "Housing" },
    { id: ids.otherCategory, user_id: other, name: "Other's category" },
  ]);
  await db.insert(schema.accounts).values({
    id: ids.account,
    user_id: owner,
    name: "Main",
  });
  await db.insert(schema.transactions).values({
    id: ids.txn,
    user_id: owner,
    account_id: ids.account,
    date: "2026-12-01",
    amount_minor: -1500,
    category_id: ids.child,
  });
  await db.insert(schema.categorization_rules).values([
    {
      id: ids.rule,
      user_id: owner,
      pattern: "ORGANIC",
      category_id: ids.grandchild,
    },
    {
      id: ids.otherRule,
      user_id: other,
      pattern: "OTHER",
      category_id: ids.otherCategory,
    },
  ]);
  await db.insert(schema.receipts).values({
    id: ids.receipt,
    user_id: owner,
    transaction_id: ids.txn,
  });
  await db.insert(schema.receipt_items).values({
    id: ids.item,
    receipt_id: ids.receipt,
    name: "Carrots",
    total_price_minor: 1500,
    category_id: ids.parent,
  });
  await db.insert(schema.budgets).values([
    { id: budgetIds.parent, user_id: owner, category_id: ids.parent, limit_minor: 50000 },
    { id: budgetIds.child, user_id: owner, category_id: ids.child, limit_minor: 20000 },
    { id: budgetIds.grandchild, user_id: owner, category_id: ids.grandchild, limit_minor: 10000 },
    { id: budgetIds.sibling, user_id: owner, category_id: ids.sibling, limit_minor: 70000 },
    { id: budgetIds.other, user_id: other, category_id: ids.otherCategory, limit_minor: 30000 },
  ]);
  await db.insert(schema.budget_notifications).values(
    (Object.keys(ledgerIds) as (keyof typeof ledgerIds)[]).map((key) => ({
      id: ledgerIds[key],
      user_id: key === "other" ? other : owner,
      budget_id: budgetIds[key],
      month: "2026-12",
      outcome: "sent" as const,
    })),
  );
}

async function remainingLedgerIds() {
  const rows = await db
    .select({ id: schema.budget_notifications.id })
    .from(schema.budget_notifications)
    .where(inArray(schema.budget_notifications.id, Object.values(ledgerIds)));
  return rows.map((r) => r.id).sort();
}

async function remainingBudgets() {
  const rows = await db
    .select({
      id: schema.budgets.id,
      category_id: schema.budgets.category_id,
      limit_minor: schema.budgets.limit_minor,
    })
    .from(schema.budgets)
    .where(inArray(schema.budgets.id, Object.values(budgetIds)));
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}

/** Budgets whose category row is gone — must always be empty. */
async function orphanBudgets() {
  const rows = await db
    .select({ id: schema.budgets.id })
    .from(schema.budgets)
    .leftJoin(
      schema.categories,
      eq(schema.budgets.category_id, schema.categories.id),
    )
    .where(isNull(schema.categories.id));
  return rows.map((r) => r.id);
}

async function categoryIds(...wanted: string[]) {
  const rows = await db
    .select({ id: schema.categories.id })
    .from(schema.categories)
    .where(inArray(schema.categories.id, wanted));
  return rows.map((r) => r.id).sort();
}

async function ruleIds(...wanted: string[]) {
  const rows = await db
    .select({ id: schema.categorization_rules.id })
    .from(schema.categorization_rules)
    .where(inArray(schema.categorization_rules.id, wanted));
  return rows.map((r) => r.id).sort();
}

async function txnCategory() {
  const [row] = await db
    .select({ category_id: schema.transactions.category_id })
    .from(schema.transactions)
    .where(eq(schema.transactions.id, ids.txn));
  return row?.category_id;
}

async function itemCategory() {
  const [row] = await db
    .select({ category_id: schema.receipt_items.category_id })
    .from(schema.receipt_items)
    .where(eq(schema.receipt_items.id, ids.item));
  return row?.category_id;
}

async function expectOwnerDataUntouched() {
  expect(await categoryIds(ids.parent, ids.child, ids.grandchild)).toEqual(
    [ids.child, ids.grandchild, ids.parent].sort(),
  );
  expect(await ruleIds(ids.rule)).toEqual([ids.rule]);
  expect(await txnCategory()).toBe(ids.child);
  expect(await itemCategory()).toBe(ids.parent);
}

beforeEach(seed);
afterEach(async () => {
  await hardDeleteUser(owner);
  await hardDeleteUser(other);
});

describe("deleteCategoryForUser: cross-tenant requests", () => {
  it("rejects another user's category id and changes nothing", async () => {
    const result = await deleteCategoryForUser(other, { id: ids.parent });

    expect(result).toEqual({ error: "Category not found" });
    await expectOwnerDataUntouched();
  });

  it("rejects another user's category id even with the caller's own reassignment target", async () => {
    const result = await deleteCategoryForUser(other, {
      id: ids.parent,
      reassignToCategoryId: ids.otherCategory,
    });

    expect(result).toEqual({ error: "Category not found" });
    await expectOwnerDataUntouched();
    expect(await categoryIds(ids.otherCategory)).toEqual([ids.otherCategory]);
  });

  it("rejects another user's category as the reassignment target", async () => {
    const result = await deleteCategoryForUser(owner, {
      id: ids.parent,
      reassignToCategoryId: ids.otherCategory,
    });

    expect(result).toEqual({
      error: "Reassignment target category does not exist",
    });
    await expectOwnerDataUntouched();
  });

  it("returns not found for an id that does not exist", async () => {
    const result = await deleteCategoryForUser(owner, { id: "no-such-id" });

    expect(result).toEqual({ error: "Category not found" });
    await expectOwnerDataUntouched();
  });
});

describe("deleteCategoryForUser: owner requests", () => {
  it("deletes the category with every descendant and clears references", async () => {
    const result = await deleteCategoryForUser(owner, { id: ids.parent });

    expect(result).toEqual({ success: true });
    expect(await categoryIds(ids.parent, ids.child, ids.grandchild)).toEqual(
      [],
    );
    expect(await ruleIds(ids.rule)).toEqual([]);
    expect(await txnCategory()).toBeNull();
    expect(await itemCategory()).toBeNull();
    expect(await categoryIds(ids.sibling)).toEqual([ids.sibling]);
  });

  it("moves transactions to the reassignment target", async () => {
    const result = await deleteCategoryForUser(owner, {
      id: ids.parent,
      reassignToCategoryId: ids.sibling,
    });

    expect(result).toEqual({ success: true });
    expect(await txnCategory()).toBe(ids.sibling);
    expect(await categoryIds(ids.parent, ids.child, ids.grandchild)).toEqual(
      [],
    );
  });

  it("leaves another user's categories and rules alone", async () => {
    await deleteCategoryForUser(owner, { id: ids.parent });

    expect(await categoryIds(ids.otherCategory)).toEqual([ids.otherCategory]);
    expect(await ruleIds(ids.otherRule)).toEqual([ids.otherRule]);
  });
});

describe("deleteCategoryForUser: budgets", () => {
  it("removes the budgets of the deleted subtree and keeps the rest", async () => {
    const result = await deleteCategoryForUser(owner, { id: ids.parent });

    expect(result).toEqual({ success: true });
    expect(await remainingBudgets()).toEqual([
      { id: budgetIds.other, category_id: ids.otherCategory, limit_minor: 30000 },
      { id: budgetIds.sibling, category_id: ids.sibling, limit_minor: 70000 },
    ]);
    expect(await orphanBudgets()).toEqual([]);
  });

  it("with a reassignment target, removes the subtree budgets instead of moving them", async () => {
    const result = await deleteCategoryForUser(owner, {
      id: ids.parent,
      reassignToCategoryId: ids.sibling,
    });

    expect(result).toEqual({ success: true });
    expect(await remainingBudgets()).toEqual([
      { id: budgetIds.other, category_id: ids.otherCategory, limit_minor: 30000 },
      { id: budgetIds.sibling, category_id: ids.sibling, limit_minor: 70000 },
    ]);
    expect(await orphanBudgets()).toEqual([]);
  });

  it("a rejected cross-tenant delete leaves every budget in place", async () => {
    await deleteCategoryForUser(other, { id: ids.parent });

    expect((await remainingBudgets()).map((b) => b.id)).toEqual(
      Object.values(budgetIds).sort(),
    );
  });
});

describe("deleteCategoryForUser: a subcategory as reassignment target", () => {
  const refusal = {
    error: "Cannot reassign transactions to a subcategory of the category being deleted",
  };

  async function expectSubtreeBudgetsAndLedgerUntouched() {
    expect((await remainingBudgets()).map((b) => b.id)).toEqual(
      Object.values(budgetIds).sort(),
    );
    expect(await remainingLedgerIds()).toEqual(Object.values(ledgerIds).sort());
  }

  it("refuses a child as the target before any write", async () => {
    const result = await deleteCategoryForUser(owner, {
      id: ids.parent,
      reassignToCategoryId: ids.child,
    });

    expect(result).toEqual(refusal);
    await expectOwnerDataUntouched();
    await expectSubtreeBudgetsAndLedgerUntouched();
  });

  it("refuses a grandchild as the target before any write", async () => {
    const result = await deleteCategoryForUser(owner, {
      id: ids.parent,
      reassignToCategoryId: ids.grandchild,
    });

    expect(result).toEqual(refusal);
    await expectOwnerDataUntouched();
    await expectSubtreeBudgetsAndLedgerUntouched();
  });
});

describe("deleteCategoryForUser: budget notification ledger", () => {
  it("removes the ledger rows of the deleted subtree's budgets and keeps the rest", async () => {
    const result = await deleteCategoryForUser(owner, { id: ids.parent });

    expect(result).toEqual({ success: true });
    expect(await remainingLedgerIds()).toEqual(
      [ledgerIds.other, ledgerIds.sibling].sort(),
    );
    expect((await remainingBudgets()).map((b) => b.id)).toEqual(
      [budgetIds.other, budgetIds.sibling].sort(),
    );
  });

  it("with a reassignment target, removes the same ledger rows", async () => {
    const result = await deleteCategoryForUser(owner, {
      id: ids.parent,
      reassignToCategoryId: ids.sibling,
    });

    expect(result).toEqual({ success: true });
    expect(await remainingLedgerIds()).toEqual(
      [ledgerIds.other, ledgerIds.sibling].sort(),
    );
    expect((await remainingBudgets()).map((b) => b.id)).toEqual(
      [budgetIds.other, budgetIds.sibling].sort(),
    );
  });
});
