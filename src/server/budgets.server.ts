import { and, eq } from "drizzle-orm";
import { db as defaultDb, schema, type Db } from "#/db";
import { parseAmountToMinor } from "#/lib/money";
import { checkBudgetLimit, type BudgetLimitResult } from "#/server/billing.server";
import { ownedEntityExists } from "#/server/ownership.server";

//
// Monthly category budgets: create, change the limit, delete. Server-only,
// called by budgets.functions.ts with the session's user id. Every statement
// is scoped by user_id; a foreign id is indistinguishable from a missing one.

/** Largest accepted limit: 20,000,000.00 in major units, inside int4. */
export const MAX_LIMIT_MINOR = 2_000_000_000;

export interface BudgetDeps {
  db?: Db;
}

export type BudgetError =
  | { error: string; code: "invalid_limit" | "not_found" | "budget_exists" }
  | Omit<Extract<BudgetLimitResult, { allowed: false }>, "allowed">;

export interface BudgetData {
  id: string;
  categoryId: string;
  limitMinor: number;
}

const INVALID_LIMIT: BudgetError = {
  error: "Limit must be an amount between 0.01 and 20000000.00.",
  code: "invalid_limit",
};
const CATEGORY_NOT_FOUND: BudgetError = {
  error: "Category not found",
  code: "not_found",
};
const BUDGET_NOT_FOUND: BudgetError = {
  error: "Budget not found",
  code: "not_found",
};
const BUDGET_EXISTS: BudgetError = {
  error: "This category already has a budget.",
  code: "budget_exists",
};

/** Parse a limit entered as text. Only `parseAmountToMinor` touches the
 * string; the result must be a whole number of minor units in range. */
export function parseLimit(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const minor = parseAmountToMinor(raw);
  if (minor === null || minor < 1 || minor > MAX_LIMIT_MINOR) return null;
  return minor;
}

export async function createBudgetForUser(
  userId: string,
  input: { categoryId: string; limit: string },
  deps: BudgetDeps = {},
): Promise<{ success: true; data: BudgetData } | BudgetError> {
  const db = deps.db ?? defaultDb;
  const limitMinor = parseLimit(input.limit);
  if (limitMinor === null) return INVALID_LIMIT;
  // Count and insert in one transaction, after locking the user's row:
  // parallel creates queue on the lock, so they cannot all see the same
  // count and pass the plan limit together (design section 7).
  return db.transaction(async (tx) => {
    await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .for("update");
    if (!(await ownedEntityExists("category", userId, input.categoryId, tx))) {
      return CATEGORY_NOT_FOUND;
    }
    const gate = await checkBudgetLimit(userId, tx);
    if (!gate.allowed) {
      return { code: gate.code, limit: gate.limit, error: gate.error };
    }
    const inserted = await tx
      .insert(schema.budgets)
      .values({
        id: crypto.randomUUID(),
        user_id: userId,
        category_id: input.categoryId,
        limit_minor: limitMinor,
      })
      .onConflictDoNothing({
        target: [schema.budgets.user_id, schema.budgets.category_id],
      })
      .returning({ id: schema.budgets.id });
    if (inserted.length === 0) return BUDGET_EXISTS;
    return {
      success: true as const,
      data: { id: inserted[0].id, categoryId: input.categoryId, limitMinor },
    };
  });
}

export async function updateBudgetLimitForUser(
  userId: string,
  input: { id: string; limit: string },
  deps: BudgetDeps = {},
): Promise<{ success: true; data: BudgetData } | BudgetError> {
  const db = deps.db ?? defaultDb;
  const limitMinor = parseLimit(input.limit);
  if (limitMinor === null) return INVALID_LIMIT;
  const updated = await db
    .update(schema.budgets)
    .set({ limit_minor: limitMinor, updated_at: new Date() })
    .where(
      and(eq(schema.budgets.id, input.id), eq(schema.budgets.user_id, userId)),
    )
    .returning({
      id: schema.budgets.id,
      categoryId: schema.budgets.category_id,
      limitMinor: schema.budgets.limit_minor,
    });
  if (updated.length === 0) return BUDGET_NOT_FOUND;
  return { success: true, data: updated[0] };
}

export async function deleteBudgetForUser(
  userId: string,
  input: { id: string },
  deps: BudgetDeps = {},
): Promise<{ success: true } | BudgetError> {
  const db = deps.db ?? defaultDb;
  const deleted = await db
    .delete(schema.budgets)
    .where(
      and(eq(schema.budgets.id, input.id), eq(schema.budgets.user_id, userId)),
    )
    .returning({ id: schema.budgets.id });
  if (deleted.length === 0) return BUDGET_NOT_FOUND;
  return { success: true };
}
