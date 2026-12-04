import { useState } from "react";
import { m } from "#/paraglide/messages";
import { formatMinor } from "#/lib/money";
import type {
  BudgetOverviewItem,
  BudgetsOverview,
} from "#/server/budgets.functions";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#/components/ui/alert-dialog";

//
// Presentational part of the Budgets page: the engine-unavailable banner, the
// empty state and the budgets table with inline limit editing and the remove
// confirmation. It takes a BudgetsOverview and callbacks only, so it renders
// without a server. Each callback resolves to a translated error message, or
// null on success.

export interface BudgetsTableProps {
  overview: BudgetsOverview;
  onSaveLimit: (id: string, limit: string) => Promise<string | null>;
  onRemove: (id: string) => Promise<string | null>;
}

/** "530.00 PLN": minor units with the app's display currency. */
export function formatBudgetAmount(minor: number): string {
  return `${formatMinor(minor)} ${m.analytics_currency()}`;
}

export function BudgetsTable({
  overview,
  onSaveLimit,
  onRemove,
}: BudgetsTableProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<BudgetOverviewItem | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const confirmRemove = async () => {
    if (!removing) return;
    setRemoveError(null);
    const error = await onRemove(removing.id);
    if (error) {
      setRemoveError(error);
      return;
    }
    setRemoving(null);
  };

  return (
    <div className="space-y-4">
      {!overview.engineAvailable && (
        <div
          role="status"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300"
        >
          {m.budgets_engine_unavailable()}
        </div>
      )}

      {overview.budgets.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {m.budgets_empty()}
        </p>
      ) : (
        <div className="island-shell rounded-xl overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{m.budgets_column_category()}</TableHead>
                <TableHead className="text-right">
                  {m.budgets_column_limit()}
                </TableHead>
                <TableHead className="text-right">
                  {m.budgets_column_spent()}
                </TableHead>
                <TableHead className="text-right">
                  {m.budgets_column_left()}
                </TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{m.budgets_column_actions()}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.budgets.map((budget) =>
                budget.id === editingId ? (
                  <EditRow
                    key={budget.id}
                    budget={budget}
                    onCancel={() => setEditingId(null)}
                    onSave={async (limit) => {
                      const error = await onSaveLimit(budget.id, limit);
                      if (!error) setEditingId(null);
                      return error;
                    }}
                  />
                ) : (
                  <BudgetRow
                    key={budget.id}
                    budget={budget}
                    engineAvailable={overview.engineAvailable}
                    onEdit={() => setEditingId(budget.id)}
                    onRemove={() => {
                      setRemoveError(null);
                      setRemoving(budget);
                    }}
                  />
                ),
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent className="sm:max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{m.budgets_remove_title()}</AlertDialogTitle>
            <AlertDialogDescription>
              {m.budgets_remove_confirm({
                category: removing?.categoryName ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {removeError && (
            <div
              className="rounded-md bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              {removeError}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{m.budgets_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(e) => {
                // Keep the dialog open until the server answers, so an error
                // can show inside it.
                e.preventDefault();
                void confirmRemove();
              }}
            >
              {m.budgets_remove_button()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function CategoryCell({ budget }: { budget: BudgetOverviewItem }) {
  return (
    <span className="flex items-center gap-2 font-medium">
      <span
        aria-hidden="true"
        className="size-3 shrink-0 rounded-full border border-border/50"
        style={{ backgroundColor: budget.categoryColor ?? "#6b7280" }}
      />
      {budget.categoryName}
    </span>
  );
}

function BudgetRow({
  budget,
  engineAvailable,
  onEdit,
  onRemove,
}: {
  budget: BudgetOverviewItem;
  engineAvailable: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const hasFigures =
    engineAvailable &&
    budget.spentMinor !== null &&
    budget.remainingMinor !== null;
  const isOver = hasFigures && budget.status === "over";

  let left: string;
  if (!hasFigures || budget.remainingMinor === null) {
    left = m.budgets_no_figure();
  } else if (isOver) {
    left = m.budgets_over_by({
      amount: formatBudgetAmount(-budget.remainingMinor),
    });
  } else {
    left = formatBudgetAmount(budget.remainingMinor);
  }

  return (
    <TableRow data-state={isOver ? "over" : undefined}>
      <TableCell>
        <span className="flex flex-wrap items-center gap-2">
          <CategoryCell budget={budget} />
          {isOver && (
            <Badge variant="destructive">{m.budgets_over_badge()}</Badge>
          )}
        </span>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {formatBudgetAmount(budget.limitMinor)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {hasFigures && budget.spentMinor !== null
          ? formatBudgetAmount(budget.spentMinor)
          : m.budgets_no_figure()}
      </TableCell>
      <TableCell
        className={`text-right tabular-nums ${isOver ? "font-semibold text-destructive" : ""}`}
      >
        {left}
      </TableCell>
      <TableCell className="text-right">
        <span className="inline-flex gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onEdit}
            aria-label={m.budgets_edit_limit({ category: budget.categoryName })}
          >
            <svg
              aria-hidden="true"
              className="size-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.8}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z"
              />
            </svg>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onRemove}
            aria-label={m.budgets_remove_budget({
              category: budget.categoryName,
            })}
          >
            <svg
              aria-hidden="true"
              className="size-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.8}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"
              />
            </svg>
          </Button>
        </span>
      </TableCell>
    </TableRow>
  );
}

function EditRow({
  budget,
  onSave,
  onCancel,
}: {
  budget: BudgetOverviewItem;
  onSave: (limit: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [limit, setLimit] = useState(formatMinor(budget.limitMinor));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputId = `budget-limit-${budget.id}`;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const result = await onSave(limit);
    setSaving(false);
    if (result) setError(result);
  };

  return (
    <TableRow>
      <TableCell>
        <CategoryCell budget={budget} />
      </TableCell>
      <TableCell colSpan={4}>
        <form
          onSubmit={submit}
          className="flex flex-wrap items-center justify-end gap-2"
        >
          <Label htmlFor={inputId}>{m.budgets_limit_label()}</Label>
          <Input
            id={inputId}
            type="text"
            inputMode="decimal"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            maxLength={32}
            autoFocus
            className="w-32"
            aria-invalid={error ? true : undefined}
          />
          <Button type="submit" size="sm" disabled={saving}>
            {m.budgets_save()}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onCancel}
            disabled={saving}
          >
            {m.budgets_cancel()}
          </Button>
          {error && (
            <p role="alert" className="w-full text-right text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
      </TableCell>
    </TableRow>
  );
}
