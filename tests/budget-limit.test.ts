import { describe, expect, it } from "vitest";
import { parseLimit } from "#/lib/budget-limit";

// The budget limit rule: after trimming, the limit must be plain digits with
// an optional "." and one or two fraction digits, in range. Anything the
// starter's lenient parser would misread is rejected, never saved.

describe("parseLimit rejects text the parser would misread", () => {
  it.each(["1.500,00", "1,500", "2k", "1e3", "0x10", "12abc34"])(
    "%j is not a limit",
    (raw) => {
      expect(parseLimit(raw)).toBeNull();
    },
  );
});

describe("parseLimit returns the typed amount in minor units", () => {
  it.each([
    ["150", 15000],
    ["150.5", 15050],
    ["150.50", 15050],
    ["1500.00", 150000],
    ["0150", 15000],
    ["20000000.00", 2_000_000_000],
    ["0.01", 1],
    [" 150 ", 15000],
  ])("%j is %d", (raw, minor) => {
    expect(parseLimit(raw)).toBe(minor);
  });
});

describe("parseLimit rejects every other format on purpose", () => {
  it.each(["150,50", "150 zł", "$150", "150PLN", "150.505", "+150", ".5", "150.", "1 500", "١٥٠"])(
    "%j is not a limit",
    (raw) => {
      expect(parseLimit(raw)).toBeNull();
    },
  );
});

describe("parseLimit keeps rejecting out-of-range and non-text input", () => {
  it.each(["0", "-5", "abc", "", "20000000.01"])("%j is not a limit", (raw) => {
    expect(parseLimit(raw)).toBeNull();
  });

  it.each([null, undefined, 150, 15000, {}])("%j is not a limit", (raw) => {
    expect(parseLimit(raw)).toBeNull();
  });
});
