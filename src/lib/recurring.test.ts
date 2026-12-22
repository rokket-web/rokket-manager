import { describe, expect, it } from "vitest";
import { computeTotals } from "./billing";
import { monthlyItems, signupSchedule } from "./recurring";

describe("monthlyItems", () => {
  it("charges exactly the stored total, with tax as its own monthly item", () => {
    const input = [
      { description: "Hosting", quantityMilli: 1000, unitPriceCents: 4999, taxable: true },
      { description: "Support", quantityMilli: 2500, unitPriceCents: 3333, taxable: false },
      { description: "Free extra", quantityMilli: 1000, unitPriceCents: 0, taxable: true },
    ];
    const t = computeTotals(input, 1020);
    const items = monthlyItems(input.map((l, i) => ({ ...l, amountCents: t.lineAmounts[i] })), 1020, t.taxCents);
    expect(items.map((i) => i.price_data.product_data.name)).toEqual(["Hosting", "Support (x 2.5)", "Tax (10.2%)"]);
    expect(items.reduce((sum, i) => sum + i.price_data.unit_amount * i.quantity, 0)).toBe(t.totalCents);
    expect(items.every((i) => i.price_data.recurring.interval === "month")).toBe(true);
  });
});

describe("signupSchedule", () => {
  const date = (s: string) => new Date(`${s}T00:00:00Z`);
  const now = new Date("2026-12-27T15:00:00Z");
  const plan = (billing: string, at = now) => {
    const s = signupSchedule(date(billing), at);
    return "at" in s ? [s.kind, s.at.toISOString().slice(0, 10)] : [s.kind];
  };

  it("charges at signup on the billing day", () => {
    expect(plan("2026-12-27")).toEqual(["now"]);
    expect(plan("2026-11-27")).toEqual(["now"]);
  });
  it("waits for a future date", () => {
    expect(plan("2027-01-15")).toEqual(["anchor", "2027-01-15"]);
    expect(plan("2027-03-01")).toEqual(["trial", "2027-03-01"]);
  });
  it("charges now and keeps the billing day after a late signup", () => {
    expect(plan("2026-12-22")).toEqual(["charge_then", "2027-01-22"]);
  });
  it("skips a billing day that is less than 48 hours away", () => {
    expect(plan("2026-11-28")).toEqual(["charge_then", "2027-01-28"]);
  });
  it("clamps the 31st to short months", () => {
    expect(plan("2026-12-31", new Date("2027-02-10T00:00:00Z"))).toEqual(["charge_then", "2027-02-28"]);
    expect(plan("2026-12-31", new Date("2027-02-28T00:00:00Z"))).toEqual(["now"]);
  });
});
