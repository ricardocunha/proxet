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

const createBudgetSchema = z.object({
  categoryId: z.string().min(1),
  limit: z.string().max(32),
});

const updateBudgetLimitSchema = z.object({
  id: z.string().min(1),
  limit: z.string().max(32),
});

const deleteBudgetSchema = z.object({
  id: z.string().min(1),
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
