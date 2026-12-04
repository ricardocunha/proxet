import { parseAmountToMinor } from "#/lib/money";

//
// The rule for a budget's monthly limit, shared by the server (which enforces
// it) and the Budgets page (which checks it before sending, so it can show
// every form error at once). Only `parseAmountToMinor` touches the string.

/** Largest accepted limit: 20,000,000.00 in major units, inside int4. */
export const MAX_LIMIT_MINOR = 2_000_000_000;

/** Parse a limit entered as text: a whole number of minor units in range, or
 * null. */
export function parseLimit(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const minor = parseAmountToMinor(raw);
  if (minor === null || minor < 1 || minor > MAX_LIMIT_MINOR) return null;
  return minor;
}
