// @vitest-environment node

import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  createBudgetSchema,
  deleteBudgetSchema,
  updateBudgetLimitSchema,
} from "#/server/budgets.functions";
import { LOG_REDACT } from "#/server/logger";

// Review finding S2: an id Postgres text cannot store (NUL) used to reach the
// query, and Drizzle's "Failed query ... params: 1234567,..." text then went
// to the caller and the server log, exposing the budget limit. The input
// schemas must reject such an id before any handler runs, and the rejection
// must carry neither SQL text nor the limit.

const NUL_ID = "a\u0000b";
const LIMIT_AS_TYPED = "12345.67";
const LIMIT_IN_MINOR = "1234567";
const FORBIDDEN = ["Failed query", LIMIT_IN_MINOR, LIMIT_AS_TYPED];

type Case = {
  name: string;
  schema: z.ZodType;
  idKey: "id" | "categoryId";
  input: (id: string) => Record<string, string>;
};

const cases: Case[] = [
  {
    name: "createBudgetSchema",
    schema: createBudgetSchema,
    idKey: "categoryId",
    input: (id) => ({ categoryId: id, limit: LIMIT_AS_TYPED }),
  },
  {
    name: "updateBudgetLimitSchema",
    schema: updateBudgetLimitSchema,
    idKey: "id",
    input: (id) => ({ id, limit: LIMIT_AS_TYPED }),
  },
  {
    name: "deleteBudgetSchema",
    schema: deleteBudgetSchema,
    idKey: "id",
    input: (id) => ({ id }),
  },
];

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the schema to throw a validation error");
}

function captureErrorLog(err: unknown): string {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  const logger = pino({ base: undefined, redact: LOG_REDACT }, stream);
  // Same call as the starter's captureError.
  logger.error({ err, where: "server-function" }, "unhandled server error");
  return lines.join("");
}

describe.each(cases)("$name with a NUL id", ({ schema, idKey, input }) => {
  it("fails validation with exactly one issue on the id", () => {
    const result = schema.safeParse(input(NUL_ID));
    expect(result.success).toBe(false);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.path).toEqual([idKey]);
  });

  it("throws an error that carries no SQL text and no limit", () => {
    const error = thrownBy(() => schema.parse(input(NUL_ID)));
    const texts = [
      String(error),
      (error as Error).message,
      JSON.stringify(error),
    ];
    for (const text of texts) {
      for (const forbidden of FORBIDDEN) {
        expect(text).not.toContain(forbidden);
      }
    }
  });

  it("logs a line that carries no SQL text and no limit", () => {
    const error = thrownBy(() => schema.parse(input(NUL_ID)));
    const logged = captureErrorLog(error);
    expect(logged).toContain("unhandled server error");
    for (const forbidden of FORBIDDEN) {
      expect(logged).not.toContain(forbidden);
    }
  });
});

const FORBIDDEN_IDS: [string, string][] = [
  ["empty", ""],
  ["tab", "\t"],
  ["newline", "a\nb"],
  ["U+001F", "a\u001fb"],
  ["DEL U+007F", "a\u007fb"],
  ["C1 U+0085", "a\u0085b"],
  ["129 characters", "a".repeat(129)],
];

describe.each(cases)("$name with an id the rule forbids", ({ schema, idKey, input }) => {
  it.each(FORBIDDEN_IDS)("rejects %s", (_label, id) => {
    const result = schema.safeParse(input(id));
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([[idKey]]);
  });
});

const ACCEPTED_IDS: [string, string][] = [
  ["a crypto.randomUUID() value", crypto.randomUUID()],
  ["zz-sec-b", "zz-sec-b"],
  ["no-such-budget", "no-such-budget"],
  ["budgets-user-a-cat-59", "budgets-user-a-cat-59"],
  ["128 characters", "a".repeat(128)],
];

const validInput: Record<string, (id: string) => Record<string, string>> = {
  createBudgetSchema: (id) => ({ categoryId: id, limit: "150" }),
  updateBudgetLimitSchema: (id) => ({ id, limit: "150" }),
  deleteBudgetSchema: (id) => ({ id }),
};

describe.each(cases)("$name with an id the app uses", ({ name, schema, idKey }) => {
  it.each(ACCEPTED_IDS)("accepts %s unchanged", (_label, id) => {
    const result = schema.safeParse(validInput[name](id));
    expect(result.success).toBe(true);
    expect((result.data as Record<string, string>)[idKey]).toBe(id);
  });
});
