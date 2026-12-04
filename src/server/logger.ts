import pino from "pino";
import { env } from "#/server/env";
import { getRequestContext } from "#/server/request-context";

//
// Single pino instance writing structured JSON to stdout. Level comes from
// LOG_LEVEL (validated in env.ts). Redaction is a safety net for the "never
// log financial contents" rule — the primary defense is not passing
// descriptions/amounts/receipt data to the logger in the first place.

/** Redaction config of the root logger, exported so tests can build a
 * logger with the same rules. Keys are redacted at the top level and one
 * level deep. */
export const LOG_REDACT = {
  paths: [
    "email",
    "*.email",
    "password",
    "*.password",
    "description",
    "*.description",
    "amount",
    "*.amount",
    "amount_minor",
    "*.amount_minor",
    "limit_minor",
    "*.limit_minor",
    "spent_minor",
    "*.spent_minor",
    "remaining_minor",
    "*.remaining_minor",
  ],
  censor: "[redacted]",
};

const rootLogger = pino({
  level: env.observability.logLevel,
  base: undefined,
  redact: LOG_REDACT,
});

/**
 * Logger for the current execution context. Inside a request it carries the
 * request id (and user id once authenticated) so log lines can be correlated
 * with error-tracker events; outside a request it is the bare root logger.
 */
export function getLogger(): pino.Logger {
  const ctx = getRequestContext();
  if (!ctx) return rootLogger;
  return rootLogger.child({
    requestId: ctx.requestId,
    ...(ctx.userId ? { userId: ctx.userId } : {}),
  });
}

export { rootLogger as logger };
