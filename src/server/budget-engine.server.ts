import { and, asc, eq, gte, isNotNull, lt } from "drizzle-orm";
import { z } from "zod";
import { db as defaultDb, schema } from "#/db";
import { env } from "#/server/env";

//
// TypeScript side of the budget engine contract v1 (docs/design/budgets.md
// section 3): Zod schemas for the request and response, and the HTTP client
// for POST /v1/evaluate. The client never throws and never logs request or
// response bodies: every failure is reported as { ok: false }, which callers
// treat as "engine unavailable".

export const ENGINE_CONTRACT_VERSION = 1;
export const DEFAULT_ENGINE_TIMEOUT_MS = 2000;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A `YYYY-MM-DD` string naming a real calendar day. */
const isoDate = z
  .string()
  .regex(DATE, "date must be YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  }, "date is not a real calendar day");

// Request objects are strict: unknown keys are rejected, so names, user ids
// or descriptions cannot ride along in the payload.
export const engineRequestSchema = z
  .strictObject({
    contract_version: z.literal(ENGINE_CONTRACT_VERSION),
    month: z.string().regex(MONTH, "month must be YYYY-MM"),
    categories: z.array(
      z.strictObject({ id: z.string(), parent_id: z.string().nullable() }),
    ),
    budgets: z.array(
      z.strictObject({
        id: z.string(),
        category_id: z.string(),
        limit_minor: z.int().positive(),
      }),
    ),
    transactions: z.array(
      z.strictObject({
        category_id: z.string().nullable(),
        amount_minor: z.int(),
        date: isoDate,
      }),
    ),
    notified_budget_ids: z.array(z.string()),
  })
  .superRefine((request, ctx) => {
    const categoryIds = request.categories.map((c) => c.id);
    if (new Set(categoryIds).size !== categoryIds.length) {
      ctx.addIssue({ code: "custom", message: "category ids must be unique" });
    }
    const budgetIds = request.budgets.map((b) => b.id);
    if (new Set(budgetIds).size !== budgetIds.length) {
      ctx.addIssue({ code: "custom", message: "budget ids must be unique" });
    }
    const known = new Set(categoryIds);
    if (request.budgets.some((b) => !known.has(b.category_id))) {
      ctx.addIssue({
        code: "custom",
        message: "every budget must name a category in categories",
      });
    }
  });

export const engineResponseSchema = z.object({
  contract_version: z.literal(ENGINE_CONTRACT_VERSION),
  month: z.string().regex(MONTH),
  results: z.array(
    z.object({
      budget_id: z.string(),
      limit_minor: z.int(),
      spent_minor: z.int(),
      remaining_minor: z.int(),
      status: z.enum(["over", "within"]),
      notify: z.boolean(),
    }),
  ),
});

export type EngineRequest = z.infer<typeof engineRequestSchema>;
export type EngineResponse = z.infer<typeof engineResponseSchema>;
export type EngineResult =
  | { ok: true; response: EngineResponse }
  | { ok: false };

/** The engine as callers see it: a request in, a result out, never a throw
 * by contract. Tests substitute a fake with this shape. */
export type BudgetEngine = (request: EngineRequest) => Promise<EngineResult>;

export interface EngineClientOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

/**
 * POST one evaluation to the engine. Returns { ok: false } on a timeout, a
 * network error, a non-200 status, unparsable JSON, a body that fails the
 * response schema, or a response whose month or budget ids (in order) do not
 * match the request.
 */
export async function evaluateBudgets(
  request: EngineRequest,
  options: EngineClientOptions = {},
): Promise<EngineResult> {
  const fetchImpl = options.fetch ?? fetch;
  const baseUrl = options.baseUrl ?? env.budgetEngine.url;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ENGINE_TIMEOUT_MS;
  try {
    const res = await fetchImpl(`${baseUrl}/v1/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 200) return { ok: false };
    const parsed = engineResponseSchema.safeParse(await res.json());
    if (!parsed.success) return { ok: false };
    const response = parsed.data;
    if (response.month !== request.month) return { ok: false };
    if (
      response.results.length !== request.budgets.length ||
      response.results.some((r, i) => r.budget_id !== request.budgets[i].id)
    ) {
      return { ok: false };
    }
    return { ok: true, response };
  } catch {
    return { ok: false };
  }
}

// --- Request builder ---------------------------------------------------------

type Db = typeof defaultDb;

/** First day of the month after `month` (`YYYY-MM`), as `YYYY-MM-DD`. */
function nextMonthStart(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const next = new Date(Date.UTC(year, monthNumber, 1));
  return next.toISOString().slice(0, 10);
}

/**
 * Build the contract v1 request for one user and one month (`YYYY-MM`): all
 * of the user's categories, all of the user's budgets (oldest first), and the
 * user's categorized transactions dated inside the month, signed and not
 * filtered by sign. Only ids, amounts and dates leave the app: no names,
 * descriptions, accounts or user ids. Every query filters by user_id.
 */
export async function buildEngineRequest(
  userId: string,
  month: string,
  db: Db = defaultDb,
): Promise<EngineRequest> {
  const categories = await db
    .select({
      id: schema.categories.id,
      parent_id: schema.categories.parent_id,
    })
    .from(schema.categories)
    .where(eq(schema.categories.user_id, userId))
    .orderBy(asc(schema.categories.id));
  const budgets = await db
    .select({
      id: schema.budgets.id,
      category_id: schema.budgets.category_id,
      limit_minor: schema.budgets.limit_minor,
    })
    .from(schema.budgets)
    .where(eq(schema.budgets.user_id, userId))
    .orderBy(asc(schema.budgets.created_at), asc(schema.budgets.id));
  const transactions = await db
    .select({
      category_id: schema.transactions.category_id,
      amount_minor: schema.transactions.amount_minor,
      date: schema.transactions.date,
    })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.user_id, userId),
        isNotNull(schema.transactions.category_id),
        gte(schema.transactions.date, `${month}-01`),
        lt(schema.transactions.date, nextMonthStart(month)),
      ),
    )
    .orderBy(asc(schema.transactions.date), asc(schema.transactions.id));

  return {
    contract_version: ENGINE_CONTRACT_VERSION,
    month,
    categories,
    budgets,
    transactions,
    notified_budget_ids: [],
  };
}
