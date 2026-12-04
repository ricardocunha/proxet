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

// Below md the table stacks: each budget becomes a card with the category on
// top, one "label  value" line per figure (the label comes from the cell's
// data-label), and the actions underneath. The column headers stay in the
// accessibility tree (sr-only) so the table keeps its semantics.
const HEAD_CLASS =
  "h-auto px-3 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground";
const ROW_CLASS =
  "max-md:flex max-md:flex-col max-md:gap-1.5 max-md:px-3 max-md:py-3";
const FIGURE_CLASS =
  "px-3 text-right tabular-nums max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-3 max-md:p-0 max-md:whitespace-normal max-md:before:content-[attr(data-label)] max-md:before:text-xs max-md:before:font-semibold max-md:before:uppercase max-md:before:tracking-wider max-md:before:text-muted-foreground";
const ACTION_BUTTON_CLASS =
  "h-7 px-2 rounded-md text-xs font-medium border border-input bg-background hover:bg-accent transition-colors";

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
          <Table className="max-md:block">
            <TableHeader className="max-md:sr-only">
              <TableRow className="bg-muted/40 border-line/50 hover:bg-muted/40">
                <TableHead className={HEAD_CLASS}>
                  {m.budgets_column_category()}
                </TableHead>
                <TableHead className={`${HEAD_CLASS} text-right`}>
                  {m.budgets_column_limit()}
                </TableHead>
                <TableHead className={`${HEAD_CLASS} text-right`}>
                  {m.budgets_column_spent()}
                </TableHead>
                <TableHead className={`${HEAD_CLASS} text-right`}>
                  {m.budgets_column_left()}
                </TableHead>
                <TableHead className={`${HEAD_CLASS} text-right`}>
                  {m.budgets_column_actions()}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="max-md:block">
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
    <TableRow
      data-state={isOver ? "over" : undefined}
      className={ROW_CLASS}
    >
      <TableCell className="px-3 max-md:p-0 max-md:whitespace-normal">
        <span className="flex flex-wrap items-center gap-2">
          <CategoryCell budget={budget} />
          {isOver && (
            <Badge variant="destructive">{m.budgets_over_badge()}</Badge>
          )}
        </span>
      </TableCell>
      <TableCell
        className={FIGURE_CLASS}
        data-label={m.budgets_column_limit()}
      >
        {formatBudgetAmount(budget.limitMinor)}
      </TableCell>
      <TableCell
        className={FIGURE_CLASS}
        data-label={m.budgets_column_spent()}
      >
        {hasFigures && budget.spentMinor !== null
          ? formatBudgetAmount(budget.spentMinor)
          : m.budgets_no_figure()}
      </TableCell>
      <TableCell
        className={`${FIGURE_CLASS} ${isOver ? "font-semibold text-destructive" : ""}`}
        data-label={m.budgets_column_left()}
      >
        {left}
      </TableCell>
      <TableCell className="px-3 text-right max-md:p-0 max-md:pt-1">
        <span className="inline-flex gap-1">
          <button
            type="button"
            onClick={onEdit}
            aria-label={m.budgets_edit_limit({ category: budget.categoryName })}
            className={ACTION_BUTTON_CLASS}
          >
            {m.edit()}
          </button>
          <button
            type="button"
            onClick={onRemove}
            aria-label={m.budgets_remove_budget({
              category: budget.categoryName,
            })}
            className={`${ACTION_BUTTON_CLASS} hover:bg-destructive/10 hover:text-destructive hover:border-destructive/40`}
          >
            {m.budgets_remove_button()}
          </button>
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
    <TableRow className={ROW_CLASS}>
      <TableCell className="px-3 max-md:p-0 max-md:whitespace-normal">
        <CategoryCell budget={budget} />
      </TableCell>
      <TableCell
        colSpan={4}
        className="px-3 max-md:p-0 max-md:whitespace-normal"
      >
        <form
          onSubmit={submit}
          className="flex flex-wrap items-center justify-end gap-2 max-md:justify-start"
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
            <p
              role="alert"
              className="w-full text-right text-sm text-destructive max-md:text-left"
            >
              {error}
            </p>
          )}
        </form>
      </TableCell>
    </TableRow>
  );
}
