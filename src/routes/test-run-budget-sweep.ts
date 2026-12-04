import { createFileRoute } from "@tanstack/react-router";
import { runBudgetAlertSweep } from "#/server/budget-alerts.server";

// Test-only endpoint: runs one budget alert sweep pass (the over-budget
// check for every user with a budget) synchronously so E2E tests can observe
// its effects deterministically — the real hourly loop is disarmed in
// TEST_MODE. Only enabled when TEST_MODE=1.
export const Route = createFileRoute("/test-run-budget-sweep")({
  server: {
    handlers: {
      POST: async () => {
        if (process.env.TEST_MODE !== "1") {
          return new Response("Not available", { status: 404 });
        }
        return Response.json(await runBudgetAlertSweep());
      },
    },
  },
});
