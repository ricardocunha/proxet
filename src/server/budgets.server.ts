import { and, asc, eq } from "drizzle-orm";
import { db as defaultDb, schema, type Db } from "#/db";
import { parseLimit } from "#/lib/budget-limit";
import { monthStart } from "#/server/ai-usage.server";
import { checkBudgetLimit, type BudgetLimitResult } from "#/server/billing.server";
import {
  buildEngineRequest,
  evaluateBudgets,
  type BudgetEngine,
  type EngineResponse,
} from "#/server/budget-engine.server";
import { getLogger } from "#/server/logger";
import { ownedEntityExists } from "#/server/ownership.server";

//
// Monthly category budgets: create, change the limit, delete, and the
// current month's overview (figures from the budget engine). Server-only,
// called by budgets.functions.ts with the session's user id. Every statement
// is scoped by user_id; a foreign id is indistinguishable from a missing one.

// The limit rule lives in #/lib/budget-limit so the page can check it too.
export { MAX_LIMIT_MINOR, parseLimit } from "#/lib/budget-limit";

export interface BudgetDeps {
  db?: Db;
  /** The budget engine; defaults to the HTTP client. */
  engine?: BudgetEngine;
  /** Clock for "the current month"; defaults to the real time. */
  now?: Date;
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
  const result = await db.transaction(async (tx) => {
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
  }).catch((error: unknown) => {
    // A category delete takes the same user-row lock, so the ownership check
    // above already sees a committed delete. Safety net: a foreign-key
    // violation from the insert means the category is gone, not a 500.
    // Caught outside the callback: Postgres aborted that transaction, and it
    // has been rolled back by now, so no statement runs inside it.
    if (isForeignKeyViolation(error)) return CATEGORY_NOT_FOUND;
    throw error;
  });
  // After the commit, so the FOR UPDATE lock is not held during the call.
  if ("success" in result) await suppressIfOver(userId, result.data.id, deps);
  return result;
}

/** Postgres 23503 (foreign_key_violation), on the error or on its `cause`. */
function isForeignKeyViolation(error: unknown): boolean {
  const codeOf = (value: unknown) =>
    value !== null && typeof value === "object" && "code" in value
      ? value.code
      : undefined;
  if (codeOf(error) === "23503") return true;
  return (
    error instanceof Error && codeOf(error.cause) === "23503"
  );
}

export async function updateBudgetLimitForUser(
  userId: string,
  input: { id: string; limit: string },
  deps: BudgetDeps = {},
): Promise<{ success: true; data: BudgetData } | BudgetError> {
  const db = deps.db ?? defaultDb;
  const limitMinor = parseLimit(input.limit);
  if (limitMinor === null) return INVALID_LIMIT;
  // Read the old limit and write the new one in one transaction, with the
  // row locked: two parallel edits queue on the lock, so each compares
  // against the limit the other committed, never a stale one.
  const outcome = await db.transaction(async (tx) => {
    const scope = and(
      eq(schema.budgets.id, input.id),
      eq(schema.budgets.user_id, userId),
    );
    const [current] = await tx
      .select({ limitMinor: schema.budgets.limit_minor })
      .from(schema.budgets)
      .where(scope)
      .for("update");
    if (!current) return null;
    const [updated] = await tx
      .update(schema.budgets)
      .set({ limit_minor: limitMinor, updated_at: new Date() })
      .where(scope)
      .returning({
        id: schema.budgets.id,
        categoryId: schema.budgets.category_id,
        limitMinor: schema.budgets.limit_minor,
      });
    return { updated, lowered: limitMinor < current.limitMinor };
  });
  if (!outcome) return BUDGET_NOT_FOUND;
  // Only a lowered limit suppresses (design section 7): a raise or an
  // unchanged save while over leaves the month's email to the crossing
  // write's check or the sweep. After the commit, so the FOR UPDATE lock is
  // not held during the engine call.
  if (outcome.lowered) await suppressIfOver(userId, input.id, deps);
  return { success: true, data: outcome.updated };
}

/**
 * A budget created, or whose limit was lowered, while already over gets no
 * email this month (design section 7): ask the engine and, when the written
 * budget is over, record a `suppressed` ledger row. ON CONFLICT DO NOTHING
 * keeps an existing `sent` or `no_recipient` row. Never sends and never
 * fails the write: with the engine unavailable nothing is recorded (design
 * section 12, "Missed suppression").
 */
async function suppressIfOver(
  userId: string,
  budgetId: string,
  deps: BudgetDeps,
): Promise<void> {
  const db = deps.db ?? defaultDb;
  const engine = deps.engine ?? ((request) => evaluateBudgets(request));
  const month = utcMonth(deps.now ?? new Date());
  try {
    const request = await buildEngineRequest(userId, month, db);
    const result = await engine(request);
    if (!result.ok) {
      getLogger().warn({ userId }, "budget suppression: engine unavailable");
      return;
    }
    const written = result.response.results.find(
      (r) => r.budget_id === budgetId,
    );
    if (written?.status !== "over") return;
    await db
      .insert(schema.budget_notifications)
      .values({
        id: crypto.randomUUID(),
        user_id: userId,
        budget_id: budgetId,
        month,
        outcome: "suppressed",
      })
      .onConflictDoNothing({
        target: [
          schema.budget_notifications.budget_id,
          schema.budget_notifications.month,
        ],
      });
  } catch (error) {
    getLogger().warn(
      { userId, budgetId, errorType: error instanceof Error ? error.name : typeof error },
      "budget suppression failed",
    );
  }
}

export async function deleteBudgetForUser(
  userId: string,
  input: { id: string },
  deps: BudgetDeps = {},
): Promise<{ success: true } | BudgetError> {
  const db = deps.db ?? defaultDb;
  // One transaction: the budget's ledger rows reference it (FK, no cascade),
  // so they go first. Both statements are scoped by user_id.
  const deleted = await db.transaction(async (tx) => {
    await tx
      .delete(schema.budget_notifications)
      .where(
        and(
          eq(schema.budget_notifications.budget_id, input.id),
          eq(schema.budget_notifications.user_id, userId),
        ),
      );
    return tx
      .delete(schema.budgets)
      .where(
        and(eq(schema.budgets.id, input.id), eq(schema.budgets.user_id, userId)),
      )
      .returning({ id: schema.budgets.id });
  });
  if (deleted.length === 0) return BUDGET_NOT_FOUND;
  return { success: true };
}

// --- Overview ------------------------------------------------------------------

export interface BudgetOverviewItem {
  id: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string | null;
  limitMinor: number;
  /** null when the engine is unavailable. */
  spentMinor: number | null;
  /** Negative when over. null when the engine is unavailable. */
  remainingMinor: number | null;
  status: "over" | "within" | null;
}

export interface BudgetsOverview {
  /** `YYYY-MM`, the server's UTC month. */
  month: string;
  engineAvailable: boolean;
  budgets: BudgetOverviewItem[];
}

/** `YYYY-MM` of the UTC calendar month containing `now`. */
export function utcMonth(now: Date): string {
  return monthStart(now).toISOString().slice(0, 7);
}

/**
 * The caller's budgets for the current UTC month with spent, remaining and
 * status from the engine. When the engine fails in any way the budgets and
 * limits are still returned, with null figures and engineAvailable: false.
 * A user with no budgets causes no engine call.
 */
export async function getBudgetsOverviewForUser(
  userId: string,
  deps: BudgetDeps = {},
): Promise<BudgetsOverview> {
  const db = deps.db ?? defaultDb;
  const engine = deps.engine ?? ((request) => evaluateBudgets(request));
  const month = utcMonth(deps.now ?? new Date());

  const rows = await db
    .select({
      id: schema.budgets.id,
      categoryId: schema.budgets.category_id,
      categoryName: schema.categories.name,
      categoryColor: schema.categories.color,
      limitMinor: schema.budgets.limit_minor,
    })
    .from(schema.budgets)
    .innerJoin(
      schema.categories,
      and(
        eq(schema.budgets.category_id, schema.categories.id),
        eq(schema.categories.user_id, userId),
      ),
    )
    .where(eq(schema.budgets.user_id, userId))
    .orderBy(asc(schema.budgets.created_at), asc(schema.budgets.id));
  if (rows.length === 0) return { month, engineAvailable: true, budgets: [] };

  let response: EngineResponse | null = null;
  try {
    const result = await engine(await buildEngineRequest(userId, month, db));
    if (result.ok) response = result.response;
  } catch {
    response = null;
  }
  if (!response) {
    getLogger().warn({ userId }, "budget engine unavailable");
  }

  const figures = new Map(
    (response?.results ?? []).map((result) => [result.budget_id, result]),
  );
  return {
    month,
    engineAvailable: response !== null,
    budgets: rows.map((row) => {
      const result = figures.get(row.id);
      return {
        ...row,
        spentMinor: result?.spent_minor ?? null,
        remainingMinor: result?.remaining_minor ?? null,
        status: result?.status ?? null,
      };
    }),
  };
}
