import { formatQuantity } from "@/lib/billing";
import { bpsToPercent } from "@/lib/tax";

export type RecurringLine = {
  description: string;
  quantityMilli: number;
  unitPriceCents: number;
  taxable: boolean;
  amountCents: number;
};

/**
 * Stripe checkout items for one month. Each line goes as quantity 1 at its computed amount (Stripe has no fractional
 * quantities) and tax as its own item, so Stripe charges exactly the total stored here.
 */
export function monthlyItems(lines: RecurringLine[], taxRateBps: number, taxCents: number) {
  const item = (name: string, cents: number) => ({
    quantity: 1,
    price_data: {
      currency: "usd",
      unit_amount: cents,
      recurring: { interval: "month" as const },
      product_data: { name: name.slice(0, 250) },
    },
  });
  const items = lines
    .filter((l) => l.amountCents > 0)
    .map((l) => item(l.quantityMilli === 1000 ? l.description : `${l.description} (x ${formatQuantity(l.quantityMilli)})`, l.amountCents));
  if (taxCents > 0) items.push(item(`Tax (${bpsToPercent(taxRateBps)}%)`, taxCents));
  return items;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** `day` of the given month (UTC noon), clamped to the month's length so the 31st works in February. */
function onDay(year: number, month: number, day: number): Date {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last), 12));
}

export type SignupSchedule =
  /** Charge at signup, then monthly from today. */
  | { kind: "now" }
  /** The billing date is within a month: nothing until then, then monthly. */
  | { kind: "anchor"; at: Date }
  /** The billing date is further out: same, using a Stripe trial (the only way past one month). */
  | { kind: "trial"; at: Date }
  /** The billing date has passed: charge a full month at signup, then monthly on the billing day from `at`. */
  | { kind: "charge_then"; at: Date };

export function signupSchedule(billingDate: Date, now: Date): SignupSchedule {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (billingDate.getTime() > today) {
    const at = new Date(billingDate.getTime() + 12 * HOUR);
    const wait = at.getTime() - now.getTime();
    // Too close to survive a checkout session: just charge at signup.
    if (wait <= 2 * HOUR) return { kind: "now" };
    return { kind: wait <= 27 * DAY ? "anchor" : "trial", at };
  }
  const day = billingDate.getUTCDate();
  const [y, m] = [now.getUTCFullYear(), now.getUTCMonth()];
  if (onDay(y, m, day).getUTCDate() === now.getUTCDate()) return { kind: "now" };
  // Stripe needs a trial end at least 48 hours out; a date closer than that is covered by the charge taken now.
  const earliest = now.getTime() + 2 * DAY + HOUR;
  let i = 0;
  while (onDay(y, m + i, day).getTime() < earliest) i++;
  return { kind: "charge_then", at: onDay(y, m + i, day) };
}
