import { test, expect } from "./fixtures";

//
// Budgets page end to end (TASK.md budgets criteria, docs/design/budgets.md
// section 10). Every test gets its own verified user with the default
// categories and a "Main" account from the `signedInUser` fixture.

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
});
