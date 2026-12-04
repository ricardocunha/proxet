import { createFileRoute } from "@tanstack/react-router";
import bcrypt from "bcryptjs";
import { and, eq } from "drizzle-orm";
import { db, schema } from "#/db";
import { useAppSession } from "#/server/session";
import { seed, seedDefaultRules, seedAccount } from "#/server/seed";
import { createBudgetForUser } from "#/server/budgets.server";
import { checkBudgetAlerts } from "#/server/budget-alerts.server";

// Test-only endpoint: prepares a demo user that shows every budgets state at
// once, then redirects to /budgets signed in as that user. GET, so it can be
// opened in a browser. Only enabled when TEST_MODE=1 (same gating as
// /test-create-user).
//
// The user (fresh, verified, default categories, a "Main" account) gets:
//   - Groceries 500.00: Vegetables -320.00 and Groceries -210.00 this month,
//     so 530.00 spent and over by 30.00 (subcategory rollup); a +50.00
//     Groceries refund that does not count.
//   - Transport 400.00: Fuel -120.00 this month, so 280.00 left; -900.00 on
//     the 15th of last month that does not count.
//   - Entertainment 200.00: nothing spent.
// Three budgets put a free user at the plan limit. The budgets are created
// before any spending, so none is suppressed, and the alert check is awaited,
// so the Groceries over-budget email is captured when this returns.
export const Route = createFileRoute("/test-demo-budgets")({
  server: {
    handlers: {
      GET: async () => {
        if (process.env.TEST_MODE !== "1") {
          return new Response("Not available", { status: 404 });
        }

        const id = crypto.randomUUID();
        const username = `t_${id.slice(0, 8)}`;
        await db.insert(schema.users).values({
          id,
          username,
          email: `${username}@example.com`,
          email_verified_at: new Date(),
          password_hash: await bcrypt.hash("test-password", 4),
        });
        await seed(id);
        await seedDefaultRules(id);
        const accountId = await seedAccount(id, "Main");

        const categoryId = async (name: string) => {
          const [row] = await db
            .select({ id: schema.categories.id })
            .from(schema.categories)
            .where(
              and(
                eq(schema.categories.user_id, id),
                eq(schema.categories.name, name),
              ),
            )
            .limit(1);
          if (!row) throw new Error(`demo seed is missing category ${name}`);
          return row.id;
        };
        const groceries = await categoryId("Groceries");
        const vegetables = await categoryId("Vegetables");
        const transport = await categoryId("Transport");
        const fuel = await categoryId("Fuel");
        const entertainment = await categoryId("Entertainment");

        for (const [category, limit] of [
          [groceries, "500.00"],
          [transport, "400.00"],
          [entertainment, "200.00"],
        ] as const) {
          const result = await createBudgetForUser(id, {
            categoryId: category,
            limit,
          });
          if (!("success" in result)) {
            throw new Error(`demo budget failed: ${result.code}`);
          }
        }

        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        const lastMonth = new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15),
        )
          .toISOString()
          .slice(0, 10);
        const rows: [string, string, number, string][] = [
          [today, "Vegetables", -32000, vegetables],
          [today, "Supermarket", -21000, groceries],
          [today, "Supermarket refund", 5000, groceries],
          [today, "Fuel", -12000, fuel],
          [lastMonth, "Train pass (last month)", -90000, transport],
        ];
        await db.insert(schema.transactions).values(
          rows.map(([date, description, amountMinor, category]) => ({
            id: crypto.randomUUID(),
            user_id: id,
            account_id: accountId,
            date,
            amount_minor: amountMinor,
            description,
            category_id: category,
          })),
        );

        // Never throws when the engine is down; the page then says so.
        await checkBudgetAlerts(id).catch(() => undefined);

        const session = await useAppSession();
        await session.update({ userId: id, username, sessionVersion: 0 });

        return new Response(null, {
          status: 302,
          headers: { Location: "/budgets" },
        });
      },
    },
  },
});
