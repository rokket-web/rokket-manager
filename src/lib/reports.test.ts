import { describe, expect, it } from "vitest";
import { isoDay, resolveRange, splitPayments } from "./reports";

const now = new Date("2026-01-15T12:00:00Z");
const days = (input: Parameters<typeof resolveRange>[0]) => {
  const r = resolveRange(input, now);
  return [r.preset, isoDay(r.from), isoDay(r.to), isoDay(r.end)];
};

describe("resolveRange", () => {
  it("builds the presets, across a year boundary", () => {
    expect(days({})).toEqual(["this_month", "2026-01-01", "2026-01-31", "2026-02-01"]);
    expect(days({ range: "last_month" })).toEqual(["last_month", "2025-12-01", "2025-12-31", "2026-01-01"]);
    expect(days({ range: "this_year" })).toEqual(["this_year", "2026-01-01", "2026-12-31", "2027-01-01"]);
    expect(days({ range: "last_year" })).toEqual(["last_year", "2025-01-01", "2025-12-31", "2026-01-01"]);
  });
  it("takes custom dates, including a single day", () => {
    expect(days({ range: "custom", from: "2025-03-05", to: "2025-03-05" })).toEqual(["custom", "2025-03-05", "2025-03-05", "2025-03-06"]);
  });
  it("reports bad custom dates and falls back to this month", () => {
    for (const bad of [{ from: "2025-03-05" }, { from: "2025-02-30", to: "2025-03-01" }, { from: "2025-04-01", to: "2025-03-01" }]) {
      const r = resolveRange({ range: "custom", ...bad }, now);
      expect(r.error).toBeTruthy();
      expect(isoDay(r.from)).toBe("2026-01-01");
    }
  });
});

describe("splitPayments", () => {
  // $100 taxable at 8.25% plus $50 non-taxable.
  const invoice = { totalCents: 15_825, taxCents: 825, taxableCents: 10_000 };
  const sum = (rows: ReturnType<typeof splitPayments>, k: "taxCents" | "taxableCents" | "nonTaxableCents") =>
    rows.reduce((s, r) => s + r[k], 0);

  it("splits a full payment into the invoice's own figures", () => {
    expect(splitPayments(invoice, [15_825])).toEqual([
      { collectedCents: 15_825, taxCents: 825, taxableCents: 10_000, nonTaxableCents: 5_000 },
    ]);
  });
  it("adds up exactly when paid in pieces", () => {
    const rows = splitPayments(invoice, [3_333, 3_333, 9_159]);
    expect([sum(rows, "taxCents"), sum(rows, "taxableCents"), sum(rows, "nonTaxableCents")]).toEqual([825, 10_000, 5_000]);
  });
  it("reverses tax on refunds", () => {
    expect(sum(splitPayments(invoice, [15_825, -15_825]), "taxCents")).toBe(0);
    expect(splitPayments(invoice, [15_825, -5_000])[1].taxCents).toBeLessThan(0);
  });
  it("adds no tax for an overpayment", () => {
    const rows = splitPayments(invoice, [15_825, 1_000]);
    expect(rows[1]).toEqual({ collectedCents: 1_000, taxCents: 0, taxableCents: 0, nonTaxableCents: 1_000 });
  });
});
