import { createFileRoute } from "@tanstack/react-router";
import { m } from "#/paraglide/messages";

export const Route = createFileRoute("/_authed/budgets")({
  component: BudgetsPage,
});

function BudgetsPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-line/50 bg-header-bg/80 backdrop-blur-sm">
        <div className="page-wrap py-4">
          <h1 className="text-xl font-bold display-title">
            {m.budgets_title()}
          </h1>
        </div>
      </header>
    </div>
  );
}
