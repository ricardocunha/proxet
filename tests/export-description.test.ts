import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The settings page tells the user what the data export contains. Budgets
// are in the export, so the text must say so.

const messages = JSON.parse(
  readFileSync(join(__dirname, "..", "messages", "en.json"), "utf8"),
) as Record<string, string>;

describe("export description text", () => {
  it("settings_export_desc mentions budgets", () => {
    expect(messages.settings_export_desc).toMatch(/budgets/i);
  });
});
