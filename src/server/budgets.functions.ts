import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  createBudgetForUser,
  deleteBudgetForUser,
  getBudgetsOverviewForUser,
  updateBudgetLimitForUser,
} from "#/server/budgets.server";
import { requireUserId } from "#/server/session";

export type {
  BudgetOverviewItem,
  BudgetsOverview,
} from "#/server/budgets.server";

//
// Client-callable budgets surface. Each handler resolves the session user,
// then delegates to budgets.server.ts, which holds every query. The limit
// travels as text and is parsed server-side with parseAmountToMinor.

// An id is a text primary key: 1 to 128 characters with no C0 control
// (U+0000-U+001F), DEL (U+007F) or C1 control (U+0080-U+009F). Postgres text
// cannot store NUL, so such an id must fail validation here, before any query
// runs (review finding S2: the failed query's text carried the limit to the
// caller and the log). No real id holds the other controls or is longer.
// Ids are not always uuids (fixtures use "zz-sec-b"), so no uuid check.
function hasControlCharacter(id: string): boolean {
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export const budgetIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((id) => !hasControlCharacter(id), {
    message: "Id contains a control character",
  });

export const createBudgetSchema = z.object({
  categoryId: budgetIdSchema,
  limit: z.string().max(32),
});

export const updateBudgetLimitSchema = z.object({
  id: budgetIdSchema,
  limit: z.string().max(32),
});

export const deleteBudgetSchema = z.object({
  id: budgetIdSchema,
});

export const getBudgetsOverview = createServerFn({ method: "GET" }).handler(
  async () => {
    const userId = await requireUserId();
    return getBudgetsOverviewForUser(userId);
  },
);

export const createBudget = createServerFn({ method: "POST" })
  .inputValidator(createBudgetSchema)
  .handler(async ({ data }) => {
    const userId = await requireUserId();
    return createBudgetForUser(userId, data);
  });

export const updateBudgetLimit = createServerFn({ method: "POST" })
  .inputValidator(updateBudgetLimitSchema)
  .handler(async ({ data }) => {
    const userId = await requireUserId();
    return updateBudgetLimitForUser(userId, data);
  });

export const deleteBudget = createServerFn({ method: "POST" })
  .inputValidator(deleteBudgetSchema)
  .handler(async ({ data }) => {
    const userId = await requireUserId();
    return deleteBudgetForUser(userId, data);
  });
