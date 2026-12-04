import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { m } from "#/paraglide/messages";
import { getLocale } from "#/paraglide/runtime";
import { BudgetsTable } from "#/components/budgets-table";
import { parseLimit } from "#/lib/budget-limit";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Select, SelectItem } from "#/components/ui/select";
import {
  createBudget,
  deleteBudget,
  getBudgetsOverview,
  updateBudgetLimit,
} from "#/server/budgets.functions";
import { getBillingStatus } from "#/server/billing.functions";
import { getCategories } from "#/server/categories.functions";

export const Route = createFileRoute("/_authed/budgets")({
  component: BudgetsPage,
});

const BUDGETS_QUERY_KEY = ["budgets"] as const;
// Shared with the billing page, so a budget change refreshes its usage too.
const BILLING_QUERY_KEY = ["billing"] as const;
const CATEGORIES_QUERY_KEY = ["categories"] as const;

type CategoryRow = Awaited<ReturnType<typeof getCategories>>[number];

/** A budget server function result: success, or an error with a code. */
type BudgetResult =
  | { success: true }
  | { error: string; code: string; limit?: number | null };

/** Map a result code to page text; the server's English text is never shown. */
function budgetErrorMessage(result: BudgetResult): string | null {
  if ("success" in result) return null;
  switch (result.code) {
    case "invalid_limit":
      return m.budgets_error_invalid_limit();
    case "not_found":
      return m.budgets_error_not_found();
    case "budget_exists":
      return m.budgets_error_exists();
    case "budget_limit_reached":
      return m.budgets_limit_reached({ limit: result.limit ?? 0 });
    default:
      return m.budgets_error_generic();
  }
}

/** "December 2026" for the overview's `YYYY-MM` month, in UTC. */
function formatMonth(month: string): string {
  const [year, monthIndex] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthIndex - 1, 1)).toLocaleString(
    getLocale(),
    { month: "long", year: "numeric", timeZone: "UTC" },
  );
}

/** Category options as "Parent / Child", in tree order. */
function categoryOptions(
  categories: CategoryRow[],
): { id: string; label: string }[] {
  const byParent = new Map<string | null, CategoryRow[]>();
  for (const category of categories) {
    const key = category.parent_id ?? null;
    byParent.set(key, [...(byParent.get(key) ?? []), category]);
  }
  const options: { id: string; label: string }[] = [];
  const visit = (parentId: string | null, prefix: string, seen: Set<string>) => {
    const children = [...(byParent.get(parentId) ?? [])].sort(
      (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0),
    );
    for (const child of children) {
      if (seen.has(child.id)) continue;
      const label = prefix ? `${prefix} / ${child.name}` : child.name;
      options.push({ id: child.id, label });
      visit(child.id, label, new Set([...seen, child.id]));
    }
  };
  visit(null, "", new Set());
  return options;
}

function BudgetsPage() {
  const queryClient = useQueryClient();
  const getBudgetsOverviewFn = useServerFn(getBudgetsOverview);
  const getBillingStatusFn = useServerFn(getBillingStatus);
  const getCategoriesFn = useServerFn(getCategories);
  const createBudgetFn = useServerFn(createBudget);
  const updateBudgetLimitFn = useServerFn(updateBudgetLimit);
  const deleteBudgetFn = useServerFn(deleteBudget);

  const { data: overview, isLoading } = useQuery({
    queryKey: BUDGETS_QUERY_KEY,
    queryFn: () => getBudgetsOverviewFn(),
    refetchOnMount: true,
    staleTime: 0,
  });
  const { data: billing } = useQuery({
    queryKey: BILLING_QUERY_KEY,
    queryFn: () => getBillingStatusFn(),
    refetchOnMount: true,
    staleTime: 0,
  });
  const { data: categories = [] } = useQuery({
    queryKey: CATEGORIES_QUERY_KEY,
    queryFn: () => getCategoriesFn(),
    refetchOnMount: true,
    staleTime: 0,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: BUDGETS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: BILLING_QUERY_KEY });
  };

  const createMutation = useMutation({
    mutationFn: (data: { categoryId: string; limit: string }) =>
      createBudgetFn({ data }),
    onSuccess: invalidate,
  });
  const updateMutation = useMutation({
    mutationFn: (data: { id: string; limit: string }) =>
      updateBudgetLimitFn({ data }),
    onSuccess: invalidate,
  });
  const deleteMutation = useMutation({
    mutationFn: (data: { id: string }) => deleteBudgetFn({ data }),
    onSuccess: invalidate,
  });

  const budgeted = new Set(overview?.budgets.map((b) => b.categoryId) ?? []);
  const options = categoryOptions(categories).filter(
    (option) => !budgeted.has(option.id),
  );

  const maxBudgets = billing?.entitlements.maxBudgets ?? null;
  const budgetsUsed = billing?.usage.budgetsUsed ?? 0;
  const limitReached = maxBudgets !== null && budgetsUsed >= maxBudgets;

  const saveLimit = async (id: string, limit: string) => {
    try {
      return budgetErrorMessage(await updateMutation.mutateAsync({ id, limit }));
    } catch {
      return m.budgets_error_generic();
    }
  };
  const remove = async (id: string) => {
    try {
      return budgetErrorMessage(await deleteMutation.mutateAsync({ id }));
    } catch {
      return m.budgets_error_generic();
    }
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-line/50 bg-header-bg/80 backdrop-blur-sm">
        <div className="page-wrap py-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold display-title">
              {m.budgets_title()}
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              {m.budgets_subtitle()}
            </p>
            {overview && (
              <p className="text-sm font-medium mt-1">
                {formatMonth(overview.month)}
              </p>
            )}
          </div>
          {billing && (
            <p className="text-sm text-muted-foreground tabular-nums">
              {maxBudgets === null
                ? m.budgets_usage_unlimited({ used: budgetsUsed })
                : m.budgets_usage({ used: budgetsUsed, limit: maxBudgets })}
            </p>
          )}
        </div>
      </header>

      <main className="page-wrap py-8 space-y-6">
        {/* A budget_limit_reached result from a race shows in the form; the
            mutation then refreshes billing status and this section replaces
            the form. */}
        {billing && limitReached && maxBudgets !== null && (
          <LimitReached limit={maxBudgets} />
        )}
        {billing && !limitReached && (
          <AddBudgetForm
            options={options}
            onCreate={async (data) => {
              try {
                return budgetErrorMessage(await createMutation.mutateAsync(data));
              } catch {
                return m.budgets_error_generic();
              }
            }}
          />
        )}

        {isLoading || !overview ? (
          <div className="flex items-center justify-center py-16">
            <span className="text-sm text-muted-foreground">{m.loading()}</span>
          </div>
        ) : (
          <BudgetsTable
            overview={overview}
            onSaveLimit={saveLimit}
            onRemove={remove}
          />
        )}
      </main>
    </div>
  );
}

function LimitReached({ limit }: { limit: number }) {
  return (
    <section className="island-shell rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm">{m.budgets_limit_reached({ limit })}</p>
      <Button asChild>
        <Link to="/billing">{m.budgets_upgrade_link()}</Link>
      </Button>
    </section>
  );
}

function AddBudgetForm({
  options,
  onCreate,
}: {
  options: { id: string; label: string }[];
  onCreate: (data: {
    categoryId: string;
    limit: string;
  }) => Promise<string | null>;
}) {
  const [categoryId, setCategoryId] = useState("");
  const [limit, setLimit] = useState("");
  // Field errors are checked together before sending, so every problem
  // shows at once. The server checks the limit again with the same rule.
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  // An error from the server that is not about one field.
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextCategoryError = categoryId
      ? null
      : m.budgets_error_category_required();
    const nextLimitError =
      parseLimit(limit) === null ? m.budgets_error_invalid_limit() : null;
    setCategoryError(nextCategoryError);
    setLimitError(nextLimitError);
    setError(null);
    if (nextCategoryError || nextLimitError) return;

    setSubmitting(true);
    const result = await onCreate({ categoryId, limit });
    setSubmitting(false);
    if (result) {
      setError(result);
      return;
    }
    setCategoryId("");
    setLimit("");
  };

  return (
    <section
      aria-labelledby="add-budget-heading"
      className="island-shell rounded-xl p-4"
    >
      <h2 id="add-budget-heading" className="text-sm font-semibold mb-3">
        {m.budgets_add_heading()}
      </h2>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <Label htmlFor="budget-category" className="mb-1">
            {m.budgets_category_label()}
          </Label>
          <Select
            id="budget-category"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-invalid={categoryError ? true : undefined}
            aria-describedby={categoryError ? "budget-category-error" : undefined}
          >
            <SelectItem value="">{m.budgets_category_placeholder()}</SelectItem>
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.label}
              </SelectItem>
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Label htmlFor="budget-limit" className="mb-1">
            {m.budgets_limit_label()}
          </Label>
          <Input
            id="budget-limit"
            type="text"
            inputMode="decimal"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            maxLength={32}
            aria-invalid={limitError || error ? true : undefined}
            aria-describedby={limitError ? "budget-limit-error" : undefined}
          />
        </div>
        <Button type="submit" disabled={submitting}>
          {submitting ? m.budgets_adding() : m.budgets_add_button()}
        </Button>
      </form>
      {/* Field errors sit under the row, so the inputs and the button stay
          aligned; each is tied to its field with aria-describedby. */}
      {categoryError && (
        <p
          id="budget-category-error"
          role="alert"
          className="mt-2 text-sm text-destructive"
        >
          {categoryError}
        </p>
      )}
      {limitError && (
        <p
          id="budget-limit-error"
          role="alert"
          className="mt-2 text-sm text-destructive"
        >
          {limitError}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
