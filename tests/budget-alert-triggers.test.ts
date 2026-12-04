import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Where the over-budget check is started. Server functions need a session
// to run, so these are source scans: each handler is sliced from
// `export const <name> =` to the next top-level `export`.

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const FILES: Record<string, string> = {
  createTransaction: "src/server/transactions.functions.ts",
  updateTransaction: "src/server/transactions.functions.ts",
  deleteTransaction: "src/server/transactions.functions.ts",
  confirmImport: "src/server/imports.functions.ts",
  deleteImportBatch: "src/server/imports.functions.ts",
  saveReceiptAndLink: "src/server/receipts.functions.ts",
  deleteReceipt: "src/server/receipts.functions.ts",
  applyRuleToExisting: "src/server/categorization.functions.ts",
  reCategorizeTransactions: "src/server/categorization.functions.ts",
  updateCategory: "src/server/categories.functions.ts",
  deleteCategory: "src/server/categories.functions.ts",
  createBudget: "src/server/budgets.functions.ts",
  updateBudgetLimit: "src/server/budgets.functions.ts",
  deleteBudget: "src/server/budgets.functions.ts",
};

/** The source of one exported handler, up to the next top-level export. */
function handlerSource(name: string): string {
  const source = read(FILES[name]);
  const start = source.indexOf(`export const ${name} =`);
  if (start === -1) throw new Error(`${name} not found in ${FILES[name]}`);
  const next = source.indexOf("\nexport ", start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

const TRIGGERS = [
  "createTransaction",
  "updateTransaction",
  "confirmImport",
  "saveReceiptAndLink",
  "applyRuleToExisting",
  "reCategorizeTransactions",
  "updateCategory",
  "deleteCategory",
];

const NOT_TRIGGERS = [
  "deleteTransaction",
  "deleteImportBatch",
  "deleteReceipt",
  "createBudget",
  "updateBudgetLimit",
  "deleteBudget",
];

describe("budget alert trigger sites", () => {
  it.each(TRIGGERS)("%s schedules the budget alert check", (name) => {
    expect(handlerSource(name)).toContain("scheduleBudgetAlertCheck(");
  });

  it.each(NOT_TRIGGERS)("%s does not schedule the check", (name) => {
    expect(handlerSource(name)).not.toContain("scheduleBudgetAlertCheck");
  });

  it.each(TRIGGERS)("%s does not await the check", (name) => {
    expect(handlerSource(name)).not.toMatch(
      /await\s+scheduleBudgetAlertCheck|await\s+checkBudgetAlerts/,
    );
  });
});

describe("budget alert sweep entry points", () => {
  it("the maintenance loop runs the budget sweep in its own catch", () => {
    const source = read("src/server/maintenance.server.ts");
    expect(source).toMatch(/runBudgetAlertSweep\(\)\s*\.catch\(/);
    expect(source).toMatch(/runComplianceSweep\(\)\s*\.catch\(/);
    expect(source).toMatch(/if \(env\.isTestMode\) return;/);
  });

  it("POST /test-run-budget-sweep exists behind the TEST_MODE gate", () => {
    const path = "src/routes/test-run-budget-sweep.ts";
    expect(existsSync(join(root, path))).toBe(true);
    const source = read(path);
    expect(source).toContain('createFileRoute("/test-run-budget-sweep")');
    expect(source).toContain('process.env.TEST_MODE !== "1"');
    expect(source).toContain("status: 404");
    expect(source).toContain("await runBudgetAlertSweep()");
  });
});
