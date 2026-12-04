// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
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
