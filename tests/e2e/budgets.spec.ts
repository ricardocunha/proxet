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

/** Today's UTC date at 12:00, as a datetime-local value. */
function todayAtNoon(): string {
  return `${new Date().toISOString().slice(0, 10)}T12:00`;
}

/** The 15th of the previous UTC month at 12:00, as a datetime-local value. */
function previousMonthAtNoon(): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  return `${d.toISOString().slice(0, 10)}T12:00`;
}

/** Create a transaction through the Transactions page "New Transaction" dialog. */
async function addTransaction(
  page: Page,
  opts: {
    date: string;
    description: string;
    amount: string;
    category: string;
    isIncome?: boolean;
  },
) {
  await page.goto("/transactions");
  await page
    .getByRole("banner")
    .getByRole("button", { name: "Add Transaction" })
    .click();
  const modal = page.getByRole("dialog", { name: "New Transaction" });
  await modal.getByLabel("Date").fill(opts.date);
  await modal.getByLabel("Description").fill(opts.description);
  await modal
    .getByRole("spinbutton", { name: "Amount", exact: true })
    .fill(opts.amount);
  await modal.getByLabel("Account").selectOption("Main (PLN)");
  await modal.getByLabel("Category").selectOption({ label: opts.category });
  if (opts.isIncome) {
    await modal.getByLabel("Income").check();
  }
  await modal.getByRole("button", { name: "Create Transaction" }).click();
  await expect(modal).toBeHidden();
}

const DINING_SUBJECT = "You went over your Dining Out budget — Finance Tracker";

/** Captured emails to `to` whose subject is exactly `subject`. */
async function countEmails(page: Page, to: string, subject: string) {
  const res = await page.request.get(
    `/test-emails?to=${encodeURIComponent(to)}`,
  );
  const { emails } = (await res.json()) as { emails: { subject: string }[] };
  return emails.filter((e) => e.subject === subject).length;
}

// Dates are entered in the browser's time zone; pin it to UTC so "this
// month" in the browser is the server's UTC month (design section 7).
test.use({ timezoneId: "UTC" });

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

    for (const limit of ["abc", "0", "-5", "2k"]) {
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

  test("shows the category and limit errors together", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");
    await page.getByLabel("Monthly limit").fill("0");
    await page.getByRole("button", { name: "Add budget" }).click();

    const alerts = page.getByRole("alert");
    await expect(alerts).toHaveCount(2);
    await expect(alerts.filter({ hasText: "Choose a category." })).toHaveCount(1);
    await expect(
      alerts.filter({
        hasText: "Enter a monthly limit between 0.01 and 20000000.00.",
      }),
    ).toHaveCount(1);
    await expect(page.getByLabel("Category")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(page.getByLabel("Monthly limit")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(page.getByRole("table")).toHaveCount(0);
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

  test("shows spent, left, and the over state", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");
    await addBudget(page, "Transport", "100");
    await expect(cell(page, "Transport", "left")).toHaveText("100.00 PLN");

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Train ticket",
      amount: "60.00",
      category: "Transport",
    });
    await page.goto("/budgets");
    await expect(cell(page, "Transport", "spent")).toHaveText("60.00 PLN");
    await expect(cell(page, "Transport", "left")).toHaveText("40.00 PLN");
    await expect(
      budgetRow(page, "Transport").getByText("Over budget"),
    ).toHaveCount(0);

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Taxi",
      amount: "50.00",
      category: "Transport",
    });
    await page.goto("/budgets");
    await expect(cell(page, "Transport", "spent")).toHaveText("110.00 PLN");
    await expect(cell(page, "Transport", "left")).toHaveText(
      "Over by 10.00 PLN",
    );
    await expect(
      budgetRow(page, "Transport").getByText("Over budget", { exact: true }),
    ).toBeVisible();
  });

  test("a parent budget counts spending in its subcategories", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");
    await addBudget(page, "Groceries", "100");
    await expect(cell(page, "Groceries", "spent")).toHaveText("0.00 PLN");

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Carrots",
      amount: "30.00",
      category: "— Vegetables",
    });
    await page.goto("/budgets");
    await expect(cell(page, "Groceries", "spent")).toHaveText("30.00 PLN");
    await expect(cell(page, "Groceries", "left")).toHaveText("70.00 PLN");
  });

  test("income in the category does not reduce spent", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");
    await addBudget(page, "Shopping", "100");
    await expect(cell(page, "Shopping", "spent")).toHaveText("0.00 PLN");

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Shoes",
      amount: "40.00",
      category: "Shopping",
    });
    await page.goto("/budgets");
    await expect(cell(page, "Shopping", "spent")).toHaveText("40.00 PLN");

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Shoes refund",
      amount: "25.00",
      category: "Shopping",
      isIncome: true,
    });
    await page.goto("/budgets");
    await expect(cell(page, "Shopping", "spent")).toHaveText("40.00 PLN");
    await expect(cell(page, "Shopping", "left")).toHaveText("60.00 PLN");
  });

  test("spending from last month does not count", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");
    const monthName = new Date().toLocaleString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    await expect(page.getByText(monthName, { exact: true })).toBeVisible();
    await addBudget(page, "Health", "100");
    await expect(cell(page, "Health", "spent")).toHaveText("0.00 PLN");

    await addTransaction(page, {
      date: previousMonthAtNoon(),
      description: "Dentist last month",
      amount: "80.00",
      category: "Health",
    });
    await page.goto("/budgets");
    await expect(cell(page, "Health", "spent")).toHaveText("0.00 PLN");

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Pharmacy this month",
      amount: "10.00",
      category: "Health",
    });
    await page.goto("/budgets");
    await expect(cell(page, "Health", "spent")).toHaveText("10.00 PLN");
  });

  test("sends one over-budget email per budget per month", async ({
    page,
    signedInUser,
  }) => {
    const email = `${signedInUser.username}@example.com`;
    await page.goto("/budgets");
    await addBudget(page, "Entertainment / Dining Out", "50");
    await expect(cell(page, "Dining Out", "limit")).toHaveText("50.00 PLN");

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Dinner",
      amount: "60.00",
      category: "— Dining Out",
    });
    await expect
      .poll(() => countEmails(page, email, DINING_SUBJECT))
      .toBe(1);

    await addTransaction(page, {
      date: todayAtNoon(),
      description: "Lunch",
      amount: "20.00",
      category: "— Dining Out",
    });
    const sweep = await page.request.post("/test-run-budget-sweep");
    expect(sweep.ok()).toBe(true);
    // The check a transaction triggers runs after the response, so a
    // duplicate could arrive late: the count must stay at 1 for a while,
    // not just read 1 once.
    for (let i = 0; i < 6; i++) {
      expect(await countEmails(page, email, DINING_SUBJECT)).toBe(1);
      await page.waitForTimeout(250);
    }

    // Pretend the email went out last month: this month is not yet notified.
    const backdate = await page.request.post(
      `/test-backdate?userId=${signedInUser.userId}&budgetAlertMonths=1`,
    );
    expect(backdate.status()).toBe(200);
    const secondSweep = await page.request.post("/test-run-budget-sweep");
    expect(secondSweep.ok()).toBe(true);
    await expect
      .poll(() => countEmails(page, email, DINING_SUBJECT))
      .toBe(2);
  });

  test("free plan stops at 3 budgets; Pro allows more", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    await page.goto("/budgets");
    await addBudget(page, "Groceries", "100");
    await expect(page.getByText("1 of 3 budgets")).toBeVisible();
    await addBudget(page, "Transport", "100");
    await expect(page.getByText("2 of 3 budgets")).toBeVisible();
    await addBudget(page, "Health", "100");

    await expect(page.getByText("3 of 3 budgets")).toBeVisible();
    await expect(
      page.getByText("You have reached the free plan limit of 3 budgets."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Upgrade to Pro" }),
    ).toHaveAttribute("href", "/billing");
    await expect(page.getByRole("button", { name: "Add budget" })).toHaveCount(
      0,
    );

    const plan = await page.request.post("/test-set-plan?plan=pro");
    expect(plan.ok()).toBe(true);
    await page.reload();
    await expect(page.getByRole("button", { name: "Add budget" })).toBeVisible();
    await addBudget(page, "Shopping", "100");
    await expect(budgetRow(page, "Shopping")).toBeVisible();
    await expect(page.getByText("4 budgets (unlimited)")).toBeVisible();
  });

  test("deleting a category removes its budget", async ({
    page,
    signedInUser: _signedInUser,
  }) => {
    const categoryName = `Budget Cat ${crypto.randomUUID().slice(0, 8)}`;
    await page.goto("/categories");
    await page.getByRole("button", { name: "Add Category" }).click();
    await page.getByLabel("Name").fill(categoryName);
    await page.getByRole("button", { name: "Create Category" }).click();
    await expect(
      page.getByRole("row").filter({ hasText: categoryName }),
    ).toBeVisible();

    await page.goto("/budgets");
    await addBudget(page, "Groceries", "100");
    await expect(page.getByText("1 of 3 budgets")).toBeVisible();
    await addBudget(page, categoryName, "75");
    await expect(cell(page, categoryName, "limit")).toHaveText("75.00 PLN");
    await expect(page.getByText("2 of 3 budgets")).toBeVisible();

    await page.goto("/categories");
    await page
      .getByRole("row")
      .filter({ hasText: categoryName })
      .getByRole("button", { name: "Delete" })
      .click();
    await page
      .getByRole("alertdialog", { name: "Delete Category" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.locator("main").getByText(categoryName)).toBeHidden();

    await page.goto("/budgets");
    await expect(budgetRow(page, "Groceries")).toBeVisible();
    await expect(budgetRow(page, categoryName)).toHaveCount(0);
    await expect(page.getByText("1 of 3 budgets")).toBeVisible();
  });

  test("demo route prepares the budgets demo", async ({ page }) => {
    await page.goto("/test-demo-budgets");
    await expect(page).toHaveURL("/budgets");

    await expect(page.getByRole("table").getByRole("row")).toHaveCount(4);
    await expect(cell(page, "Groceries", "spent")).toHaveText("530.00 PLN");
    await expect(cell(page, "Groceries", "left")).toHaveText(
      "Over by 30.00 PLN",
    );
    await expect(
      budgetRow(page, "Groceries").getByText("Over budget", { exact: true }),
    ).toBeVisible();
    await expect(cell(page, "Transport", "spent")).toHaveText("120.00 PLN");
    await expect(cell(page, "Transport", "left")).toHaveText("280.00 PLN");
    await expect(cell(page, "Entertainment", "spent")).toHaveText("0.00 PLN");
    await expect(page.getByText("3 of 3 budgets")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Upgrade to Pro" }),
    ).toHaveAttribute("href", "/billing");
  });

  test("every budget's figures and actions fit a 390px phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/test-demo-budgets");
    await expect(page).toHaveURL("/budgets");

    // No sideways scrolling: the budgets fit their card.
    const container = page.locator('[data-slot="table-container"]');
    await expect(container).toBeVisible();
    expect(
      await container.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);

    for (const category of ["Groceries", "Transport", "Entertainment"]) {
      await page
        .getByRole("button", { name: `Edit limit for ${category}` })
        .scrollIntoViewIfNeeded();
      for (const column of ["limit", "spent", "left"] as const) {
        await expect(cell(page, category, column)).toBeInViewport({ ratio: 1 });
      }
      await expect(
        page.getByRole("button", { name: `Edit limit for ${category}` }),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole("button", { name: `Remove budget for ${category}` }),
      ).toBeInViewport({ ratio: 1 });
    }
    await expect(cell(page, "Groceries", "left")).toHaveText(
      "Over by 30.00 PLN",
    );
    await expect(
      budgetRow(page, "Groceries").getByText("Over budget", { exact: true }),
    ).toBeInViewport({ ratio: 1 });

    // The actions work on the phone.
    await page.getByRole("button", { name: "Edit limit for Transport" }).click();
    const row = budgetRow(page, "Transport");
    await expect(row.getByLabel("Monthly limit")).toBeInViewport({ ratio: 1 });
    await row.getByLabel("Monthly limit").fill("450");
    await expect(row.getByRole("button", { name: "Save" })).toBeInViewport({
      ratio: 1,
    });
    await row.getByRole("button", { name: "Save" }).click();
    await expect(cell(page, "Transport", "limit")).toHaveText("450.00 PLN");

    await page
      .getByRole("button", { name: "Remove budget for Entertainment" })
      .click();
    const dialog = page.getByRole("alertdialog", { name: "Remove budget" });
    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(dialog).toBeHidden();
    await expect(budgetRow(page, "Entertainment")).toHaveCount(0);
    await expect(page.getByText("2 of 3 budgets")).toBeVisible();
  });
});
