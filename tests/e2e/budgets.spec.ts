import { test, expect, type Page } from "./fixtures";

//
// Budgets page end to end (TASK.md budgets criteria, docs/design/budgets.md
// section 10). Every test gets its own verified user with the default
// categories and a "Main" account from the `signedInUser` fixture.

async function addBudget(page: Page, category: string, limit: string) {
  await page.getByLabel("Category").selectOption({ label: category });
  await page.getByLabel("Monthly limit").fill(limit);
  await page.getByRole("button", { name: "Add budget" }).click();
}

/** The budgets table row whose first cell starts with the category name. */
function budgetRow(page: Page, category: string) {
  return page
    .getByRole("table")
    .getByRole("row")
    .filter({
      has: page.getByRole("cell").first().getByText(category, { exact: true }),
    });
}

function cell(page: Page, category: string, column: "limit" | "spent" | "left") {
  const index = { limit: 1, spent: 2, left: 3 }[column];
  return budgetRow(page, category).getByRole("cell").nth(index);
}

test.describe("Budgets page", () => {
  test("sidebar link opens the Budgets page", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/dashboard");

    const nav = page.getByRole("navigation", { name: "Main navigation" });
    const labels = (await nav.getByRole("link").allInnerTexts()).map((t) =>
      t.trim(),
    );
    expect(labels.indexOf("Budgets")).toBe(labels.indexOf("Categories") + 1);

    await nav.getByRole("link", { name: "Budgets", exact: true }).click();
    await expect(page).toHaveURL("/budgets");
    await expect(
      page.getByRole("heading", { name: "Budgets", exact: true, level: 1 }),
    ).toBeVisible();
  });

  test("sidebar link opens the Budgets page on mobile", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dashboard");

    await page.getByRole("button", { name: "Open navigation menu" }).click();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Budgets", exact: true })
      .click();
    await expect(page).toHaveURL("/budgets");
    await expect(
      page.getByRole("heading", { name: "Budgets", exact: true, level: 1 }),
    ).toBeVisible();
  });

  test("adds a budget", async ({ page, signedInUser: _signedInUser }) => {
    await page.goto("/budgets");
    await expect(
      page.getByText(
        "No budgets yet. Add one to set a monthly limit for a category.",
      ),
    ).toBeVisible();
    await expect(page.getByText("0 of 3 budgets")).toBeVisible();

    await addBudget(page, "Groceries", "250");

    await expect(budgetRow(page, "Groceries")).toBeVisible();
    await expect(cell(page, "Groceries", "limit")).toHaveText("250.00 PLN");
    await expect(cell(page, "Groceries", "spent")).toHaveText("0.00 PLN");
    await expect(cell(page, "Groceries", "left")).toHaveText("250.00 PLN");
    await expect(page.getByText("1 of 3 budgets")).toBeVisible();
    await expect(
      page.getByLabel("Category").getByRole("option", {
        name: "Groceries",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      page.getByLabel("Category").getByRole("option", {
        name: "Groceries / Vegetables",
        exact: true,
      }),
    ).toHaveCount(1);
  });

  test("rejects an invalid limit", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");

    for (const limit of ["abc", "0", "-5"]) {
      await addBudget(page, "Groceries", limit);
      await expect(page.getByRole("alert")).toHaveText(
        "Enter a monthly limit between 0.01 and 20000000.00.",
      );
    }
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(
      page.getByText(
        "No budgets yet. Add one to set a monthly limit for a category.",
      ),
    ).toBeVisible();
    await expect(page.getByText("0 of 3 budgets")).toBeVisible();
  });

  test("changes a limit and removes a budget", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");
    await addBudget(page, "Groceries", "250");
    await expect(cell(page, "Groceries", "limit")).toHaveText("250.00 PLN");

    await page.getByRole("button", { name: "Edit limit for Groceries" }).click();
    const row = budgetRow(page, "Groceries");
    await row.getByLabel("Monthly limit").fill("400");
    await row.getByRole("button", { name: "Save" }).click();
    await expect(cell(page, "Groceries", "limit")).toHaveText("400.00 PLN");
    await expect(cell(page, "Groceries", "left")).toHaveText("400.00 PLN");

    await page.reload();
    await expect(cell(page, "Groceries", "limit")).toHaveText("400.00 PLN");
    await expect(cell(page, "Groceries", "left")).toHaveText("400.00 PLN");

    await page
      .getByRole("button", { name: "Remove budget for Groceries" })
      .click();
    const dialog = page.getByRole("alertdialog", { name: "Remove budget" });
    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(dialog).toBeHidden();
    await expect(budgetRow(page, "Groceries")).toHaveCount(0);
    await expect(
      page.getByText(
        "No budgets yet. Add one to set a monthly limit for a category.",
      ),
    ).toBeVisible();
    await expect(page.getByText("0 of 3 budgets")).toBeVisible();

    await page.reload();
    await expect(
      page.getByText(
        "No budgets yet. Add one to set a monthly limit for a category.",
      ),
    ).toBeVisible();
    await expect(page.getByText("0 of 3 budgets")).toBeVisible();
  });
});
