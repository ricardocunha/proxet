// @vitest-environment node

import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { LOG_REDACT } from "#/server/logger";

// Budget figures are financial content: the redaction safety net must hide
// them at the top level and one level deep, like amount_minor.

function captureLine(obj: Record<string, unknown>): Record<string, unknown> {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  const logger = pino({ base: undefined, redact: LOG_REDACT }, stream);
  logger.info(obj, "budget figures");
  return JSON.parse(lines[0]);
}

describe("log redaction of budget figures", () => {
  it("redacts limit_minor, spent_minor and remaining_minor", () => {
    const line = captureLine({
      limit_minor: 1,
      nested: { spent_minor: 2, remaining_minor: 3 },
    });
    expect(line.limit_minor).toBe("[redacted]");
    expect(line.nested).toEqual({
      spent_minor: "[redacted]",
      remaining_minor: "[redacted]",
    });
  });

  it("lists every budget key at the top level and one level deep", () => {
    expect(LOG_REDACT.paths).toEqual(
      expect.arrayContaining([
        "limit_minor",
        "*.limit_minor",
        "spent_minor",
        "*.spent_minor",
        "remaining_minor",
        "*.remaining_minor",
      ]),
    );
  });

  it("keeps the existing redactions", () => {
    const line = captureLine({ amount_minor: 5, nested: { email: "a@b.c" } });
    expect(line.amount_minor).toBe("[redacted]");
    expect(line.nested).toEqual({ email: "[redacted]" });
  });
});
