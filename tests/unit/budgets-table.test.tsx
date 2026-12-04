import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { BudgetsTable } from "../../src/components/budgets-table";
import type { BudgetsOverview } from "../../src/server/budgets.functions";

//
// The budgets table is presentational: it renders a BudgetsOverview as given.
// These cases cover the states E2E cannot reach without stopping the shared
// engine (design section 6) and the over state.

const noop = async () => null;

function rowFor(name: string): HTMLElement {
  return screen.getByRole("row", { name: new RegExp(`^${name}`) });
}

describe("BudgetsTable", () => {
  it("shows limits and dashes, without any over state, when the engine is unavailable", () => {
    const overview: BudgetsOverview = {
      month: "2026-12",
      engineAvailable: false,
      budgets: [
        {
          id: "b1",
          categoryId: "c1",
          categoryName: "Groceries",
          categoryColor: "#4CAF50",
          limitMinor: 50000,
          spentMinor: null,
          remainingMinor: null,
          status: null,
        },
        {
          id: "b2",
          categoryId: "c2",
          categoryName: "Transport",
          categoryColor: null,
          limitMinor: 40000,
          spentMinor: null,
          remainingMinor: null,
          status: null,
        },
      ],
    };

    render(
      <BudgetsTable overview={overview} onSaveLimit={noop} onRemove={noop} />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Spending figures are unavailable right now. Your budgets and limits are shown; spent and left will return shortly.",
    );
    const groceries = within(rowFor("Groceries")).getAllByRole("cell");
    expect(groceries[1]).toHaveTextContent("500.00 PLN");
    expect(groceries[2]).toHaveTextContent("—");
    expect(groceries[3]).toHaveTextContent("—");
    const transport = within(rowFor("Transport")).getAllByRole("cell");
    expect(transport[1]).toHaveTextContent("400.00 PLN");
    expect(transport[2]).toHaveTextContent("—");
    expect(transport[3]).toHaveTextContent("—");
    expect(screen.queryByText("Over budget")).not.toBeInTheDocument();
  });

  it("marks an over budget with a badge and the amount over, and a budget at its limit as within", () => {
    const overview: BudgetsOverview = {
      month: "2026-12",
      engineAvailable: true,
      budgets: [
        {
          id: "b1",
          categoryId: "c1",
          categoryName: "Groceries",
          categoryColor: "#4CAF50",
          limitMinor: 50000,
          spentMinor: 53000,
          remainingMinor: -3000,
          status: "over",
        },
        {
          id: "b2",
          categoryId: "c2",
          categoryName: "Health",
          categoryColor: null,
          limitMinor: 10000,
          spentMinor: 10000,
          remainingMinor: 0,
          status: "within",
        },
      ],
    };

    render(
      <BudgetsTable overview={overview} onSaveLimit={noop} onRemove={noop} />,
    );

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    const groceries = rowFor("Groceries");
    expect(within(groceries).getByText("Over budget")).toBeInTheDocument();
    const cells = within(groceries).getAllByRole("cell");
    expect(cells[2]).toHaveTextContent("530.00 PLN");
    expect(cells[3]).toHaveTextContent("Over by 30.00 PLN");

    const health = rowFor("Health");
    expect(within(health).queryByText("Over budget")).not.toBeInTheDocument();
    expect(within(health).getAllByRole("cell")[3]).toHaveTextContent(
      "0.00 PLN",
    );
  });

  it("labels the row actions and the Actions column, as on the categories page", () => {
    render(
      <BudgetsTable
        overview={{
          month: "2026-12",
          engineAvailable: true,
          budgets: [
            {
              id: "b1",
              categoryId: "c1",
              categoryName: "Groceries",
              categoryColor: null,
              limitMinor: 50000,
              spentMinor: 1000,
              remainingMinor: 49000,
              status: "within",
            },
          ],
        }}
        onSaveLimit={noop}
        onRemove={noop}
      />,
    );

    const actionsHeader = screen.getByRole("columnheader", { name: "Actions" });
    expect(actionsHeader.querySelector(".sr-only")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Edit limit for Groceries" }),
    ).toHaveTextContent("Edit");
    expect(
      screen.getByRole("button", { name: "Remove budget for Groceries" }),
    ).toHaveTextContent("Remove");

    // Each figure carries its column name, shown beside it when the rows
    // stack on a narrow screen.
    const cells = within(rowFor("Groceries")).getAllByRole("cell");
    expect(cells[1]).toHaveAttribute("data-label", "Limit");
    expect(cells[2]).toHaveAttribute("data-label", "Spent");
    expect(cells[3]).toHaveAttribute("data-label", "Left");
  });

  it("shows the empty state when there are no budgets", () => {
    render(
      <BudgetsTable
        overview={{ month: "2026-12", engineAvailable: true, budgets: [] }}
        onSaveLimit={noop}
        onRemove={noop}
      />,
    );

    expect(
      screen.getByText(
        "No budgets yet. Add one to set a monthly limit for a category.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
