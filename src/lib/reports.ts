/** Pure report math and date ranges. Dates are UTC calendar days, like the rest of billing. */

export const PRESETS = [
  ["this_month", "This month"],
  ["last_month", "Last month"],
  ["this_year", "This year"],
  ["last_year", "Last year"],
  ["custom", "Custom dates"],
] as const;

export type Preset = (typeof PRESETS)[number][0];

export type Range = {
  preset: Preset;
  from: Date; // first day, inclusive
  to: Date; // last day, inclusive
  end: Date; // day after `to`, for `< end` queries
  error?: string;
};

const DAY = 86_400_000;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

function parseDay(s: string | undefined): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  // Rejects dates that roll over, such as 2026-02-30.
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s) ? d : null;
}

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Unknown presets and unusable custom dates fall back to this month (custom ones with a message). */
export function resolveRange(input: { range?: string; from?: string; to?: string }, now = new Date()): Range {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const make = (preset: Preset, from: Date, to: Date, error?: string): Range => ({
    preset,
    from,
    to,
    end: new Date(to.getTime() + DAY),
    ...(error ? { error } : {}),
  });
  const thisMonth = (preset: Preset, error?: string) => make(preset, utc(y, m, 1), utc(y, m + 1, 0), error);
  switch (input.range) {
    case "last_month":
      return make("last_month", utc(y, m - 1, 1), utc(y, m, 0));
    case "this_year":
      return make("this_year", utc(y, 0, 1), utc(y, 11, 31));
    case "last_year":
      return make("last_year", utc(y - 1, 0, 1), utc(y - 1, 11, 31));
    case "custom": {
      const from = parseDay(input.from);
      const to = parseDay(input.to);
      if (!from || !to) return thisMonth("custom", "Enter both a start and an end date. Showing this month.");
      if (from > to) return thisMonth("custom", "The start date is after the end date. Showing this month.");
      return make("custom", from, to);
    }
    default:
      return thisMonth("this_month");
  }
}

export type TaxSplit = { collectedCents: number; taxCents: number; taxableCents: number; nonTaxableCents: number };

/**
 * Split each payment on an invoice into tax, taxable sales and non-taxable sales, in proportion to the invoice.
 * Rounds on the running total, so paying an invoice in pieces adds up to exactly its tax. Refunds are negative
 * payments and reverse their share. Money above the invoice total (overpayment) carries no tax.
 * `payments` must be every successful payment on the invoice, oldest first; results are in the same order.
 */
export function splitPayments(
  invoice: { totalCents: number; taxCents: number; taxableCents: number },
  payments: number[],
): TaxSplit[] {
  const share = (paid: number, part: number) => {
    if (invoice.totalCents <= 0) return 0;
    const capped = Math.min(Math.max(paid, 0), invoice.totalCents);
    return Math.round((capped * part) / invoice.totalCents);
  };
  let paid = 0;
  return payments.map((amount) => {
    const before = paid;
    paid += amount;
    const taxCents = share(paid, invoice.taxCents) - share(before, invoice.taxCents);
    const taxableCents = share(paid, invoice.taxableCents) - share(before, invoice.taxableCents);
    return { collectedCents: amount, taxCents, taxableCents, nonTaxableCents: amount - taxCents - taxableCents };
  });
}
