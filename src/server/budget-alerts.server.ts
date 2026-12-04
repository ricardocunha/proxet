import { and, eq } from "drizzle-orm";
import { db as defaultDb, schema, type Db } from "#/db";
import { formatMoney } from "#/lib/money";
import { m } from "#/paraglide/messages";
import {
  buildEngineRequest,
  evaluateBudgets,
  type EngineResponse,
} from "#/server/budget-engine.server";
import { utcMonth, type BudgetDeps } from "#/server/budgets.server";
import { sendEmail as defaultSendEmail, type EmailMessage } from "#/server/email";
import { env } from "#/server/env";
import { getLogger } from "#/server/logger";

//
// Over-budget email (docs/design/budgets.md section 5, "Email flow"): at most
// one email per budget per UTC month. The budget_notifications ledger row is
// claimed with one conflict-guarded insert before the send, so parallel
// checks send one email.

export interface BudgetAlertDeps extends BudgetDeps {
  /** Defaults to sendEmail from email.ts. */
  sendEmail?: (message: EmailMessage) => Promise<void>;
  /** Defaults to getLogger(). */
  logger?: AlertLogger;
}

/** The logger calls this module makes. Arguments are ids, the month and
 * counts only: never amounts, category names, addresses, subjects, bodies
 * or provider error messages (they can echo the message back). */
export interface AlertLogger {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
  error(fields: object, message: string): void;
}

/** The error's class name only: its message may carry the address or body. */
function errorType(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

export interface CheckSummary {
  /** Budgets the engine evaluated. */
  evaluated: number;
  /** Ledger rows this call claimed. */
  claimed: number;
  /** Emails this call sent. */
  sent: number;
  engineAvailable: boolean;
}

export async function checkBudgetAlerts(
  userId: string,
  deps: BudgetAlertDeps = {},
): Promise<CheckSummary> {
  const db = deps.db ?? defaultDb;
  const engine = deps.engine ?? ((request) => evaluateBudgets(request));
  const send = deps.sendEmail ?? defaultSendEmail;
  const log = deps.logger ?? getLogger();
  const month = utcMonth(deps.now ?? new Date());
  const summary: CheckSummary = {
    evaluated: 0,
    claimed: 0,
    sent: 0,
    engineAvailable: true,
  };

  // Most writes are by users with no budgets: no engine call for them.
  const [anyBudget] = await db
    .select({ id: schema.budgets.id })
    .from(schema.budgets)
    .where(eq(schema.budgets.user_id, userId))
    .limit(1);
  if (!anyBudget) return summary;

  // The engine leaves out budgets already handled this month, whatever the
  // outcome; the conflict-guarded claim below is still the real guard.
  const handled = await db
    .select({ budgetId: schema.budget_notifications.budget_id })
    .from(schema.budget_notifications)
    .where(
      and(
        eq(schema.budget_notifications.user_id, userId),
        eq(schema.budget_notifications.month, month),
      ),
    );
  const request = {
    ...(await buildEngineRequest(userId, month, db)),
    notified_budget_ids: handled.map((row) => row.budgetId),
  };
  let response: EngineResponse | null = null;
  try {
    const result = await engine(request);
    if (result.ok) response = result.response;
  } catch {
    response = null;
  }
  if (!response) {
    // The hourly sweep retries; the user id is all the log carries.
    log.warn({ userId }, "budget alert check: engine unavailable");
    return { ...summary, engineAvailable: false };
  }
  summary.evaluated = response.results.length;

  const notify = response.results.filter((budget) => budget.notify);
  if (notify.length === 0) return summary;

  // Known before the claim, so the claim writes the final outcome in one
  // conflict-guarded insert.
  const [user] = await db
    .select({
      email: schema.users.email,
      verifiedAt: schema.users.email_verified_at,
    })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  const recipient = user?.email && user.verifiedAt ? user.email : null;

  for (const budget of notify) {
    const ledgerId = crypto.randomUUID();
    const claimed = await db
      .insert(schema.budget_notifications)
      .values({
        id: ledgerId,
        user_id: userId,
        budget_id: budget.budget_id,
        month,
        outcome: recipient ? "sent" : "no_recipient",
      })
      .onConflictDoNothing({
        target: [
          schema.budget_notifications.budget_id,
          schema.budget_notifications.month,
        ],
      })
      .returning({ id: schema.budget_notifications.id });
    if (claimed.length === 0) continue;
    summary.claimed++;
    if (!recipient) continue;

    try {
      await send(await overBudgetEmail(recipient, userId, month, budget, db));
      summary.sent++;
    } catch (error) {
      // Release the claim so the next check or sweep retries.
      await db
        .delete(schema.budget_notifications)
        .where(eq(schema.budget_notifications.id, ledgerId));
      log.error(
        {
          errorType: errorType(error),
          userId,
          budgetId: budget.budget_id,
          month,
        },
        "over-budget email failed",
      );
    }
  }
  return summary;
}

type BudgetResult = EngineResponse["results"][number];

/** The email for one over budget. Text only from m.*; amounts formatted with
 * formatMinor and the currency label; never a transaction description. */
async function overBudgetEmail(
  to: string,
  userId: string,
  month: string,
  budget: BudgetResult,
  db: Db,
): Promise<EmailMessage> {
  const [category] = await db
    .select({ name: schema.categories.name })
    .from(schema.budgets)
    .innerJoin(
      schema.categories,
      and(
        eq(schema.categories.id, schema.budgets.category_id),
        eq(schema.categories.user_id, userId),
      ),
    )
    .where(
      and(
        eq(schema.budgets.id, budget.budget_id),
        eq(schema.budgets.user_id, userId),
      ),
    );
  if (!category) throw new Error("budget or category no longer exists");
  const currency = m.analytics_currency();
  return {
    to,
    subject: m.email_budget_over_subject({ category: category.name }),
    text: m.email_budget_over_body({
      category: category.name,
      month,
      limit: formatMoney(budget.limit_minor, currency),
      spent: formatMoney(budget.spent_minor, currency),
      over: formatMoney(budget.spent_minor - budget.limit_minor, currency),
      link: `${env.email.baseUrl}/budgets`,
    }),
  };
}

/**
 * Fire-and-forget check for a write's trigger site: call it after the write
 * has committed, on the success path, and do not await it. It returns at
 * once; any failure is logged with the user id and never reaches the caller.
 */
export function scheduleBudgetAlertCheck(
  userId: string,
  deps: BudgetAlertDeps = {},
): void {
  void checkBudgetAlerts(userId, deps).catch((error: unknown) => {
    (deps.logger ?? getLogger()).error(
      { errorType: errorType(error), userId },
      "budget alert check failed",
    );
  });
}

export interface SweepSummary {
  /** Users with at least one budget that the sweep checked. */
  users: number;
  /** Users whose check failed (logged, then skipped). */
  failed: number;
  claimed: number;
  sent: number;
}

/**
 * The hourly retry for missed checks (engine down, send failed, a write
 * that never triggered): checkBudgetAlerts for every user with a budget,
 * one user at a time. One user's error is logged and the sweep moves on.
 */
export async function runBudgetAlertSweep(
  deps: BudgetAlertDeps = {},
): Promise<SweepSummary> {
  const db = deps.db ?? defaultDb;
  const log = deps.logger ?? getLogger();
  const users = await db
    .selectDistinct({ userId: schema.budgets.user_id })
    .from(schema.budgets)
    .orderBy(schema.budgets.user_id);
  const summary: SweepSummary = {
    users: users.length,
    failed: 0,
    claimed: 0,
    sent: 0,
  };
  for (const { userId } of users) {
    try {
      const result = await checkBudgetAlerts(userId, deps);
      summary.claimed += result.claimed;
      summary.sent += result.sent;
    } catch (error) {
      summary.failed++;
      log.error(
        { errorType: errorType(error), userId },
        "budget alert sweep: check failed",
      );
    }
  }
  log.info(summary, "budget alert sweep done");
  return summary;
}
