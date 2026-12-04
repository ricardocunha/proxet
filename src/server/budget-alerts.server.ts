import { and, eq } from "drizzle-orm";
import { db as defaultDb, schema } from "#/db";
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

//
// Over-budget email (docs/design/budgets.md section 5, "Email flow"): at most
// one email per budget per UTC month. The budget_notifications ledger row is
// claimed with one conflict-guarded insert before the send, so parallel
// checks send one email.

export interface BudgetAlertDeps extends BudgetDeps {
  /** Defaults to sendEmail from email.ts. */
  sendEmail?: (message: EmailMessage) => Promise<void>;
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
  const result = await engine(request);
  if (!result.ok) return { ...summary, engineAvailable: false };
  const response: EngineResponse = result.response;
  summary.evaluated = response.results.length;

  for (const budget of response.results) {
    if (!budget.notify) continue;
    const claimed = await db
      .insert(schema.budget_notifications)
      .values({
        id: crypto.randomUUID(),
        user_id: userId,
        budget_id: budget.budget_id,
        month,
        outcome: "sent",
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

    const [user] = await db
      .select({ email: schema.users.email })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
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
    const currency = m.analytics_currency();
    await send({
      to: user.email!,
      subject: m.email_budget_over_subject({ category: category.name }),
      text: m.email_budget_over_body({
        category: category.name,
        month,
        limit: formatMoney(budget.limit_minor, currency),
        spent: formatMoney(budget.spent_minor, currency),
        over: formatMoney(budget.spent_minor - budget.limit_minor, currency),
        link: `${env.email.baseUrl}/budgets`,
      }),
    });
    summary.sent++;
  }
  return summary;
}
