import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The privacy page lists what is stored and why. Budgets and the budget
// alert ledger are stored, and budget alert emails are a reason to store
// them, so the text must say so and carry a new "Last updated" date.

const messages = JSON.parse(
  readFileSync(join(__dirname, "..", "messages", "en.json"), "utf8"),
) as Record<string, string>;

describe("privacy page text", () => {
  it("privacy_what_body names budgets and budget alert records", () => {
    expect(messages.privacy_what_body).toMatch(/budget/i);
    expect(messages.privacy_what_body).toMatch(/alert|notification/i);
  });

  it("privacy_why_body names budget alert emails", () => {
    expect(messages.privacy_why_body).toMatch(/budget alert email/i);
  });

  it("privacy_updated has moved past the pre-budgets date", () => {
    expect(messages.privacy_updated).not.toBe("Last updated: 2026-07-11");
    expect(messages.privacy_updated).toMatch(
      /^Last updated: \d{4}-\d{2}-\d{2}$/,
    );
  });
});
