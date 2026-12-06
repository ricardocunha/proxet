import { parseAmountToMinor } from "#/lib/money";

//
// The rule for a budget's monthly limit, shared by the server (which enforces
// it) and the Budgets page (which checks it before sending, so it can show
// every form error at once). Only `parseAmountToMinor` touches the string.

/** Largest accepted limit: 20,000,000.00 in major units, inside int4. */
export const MAX_LIMIT_MINOR = 2_000_000_000;

/** The only text accepted as a limit, after trimming: ASCII digits with an
 * optional "." and one or two fraction digits. `parseAmountToMinor` is lenient
 * (it reads "2k" as 2.00 and "1,500" as 1.50), so anything else is rejected
 * before it gets there and a misread amount is never saved. */
const LIMIT_FORMAT = /^\d+(\.\d{1,2})?$/;

/** Parse a limit entered as text: a whole number of minor units in range, or
 * null. */
export function parseLimit(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!LIMIT_FORMAT.test(text)) return null;
  const minor = parseAmountToMinor(text);
  if (minor === null || minor < 1 || minor > MAX_LIMIT_MINOR) return null;
  return minor;
}
