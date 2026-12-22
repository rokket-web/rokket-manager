import { balanceCents } from "@/lib/billing";
import { appBaseUrl } from "@/server/app-url";
import { db } from "@/server/db";
import { payUrl, stripeConfigured } from "@/server/stripe";
import { resolveRecipient } from "./billing-core";

export type PayButton = { label: string; url: string };

type Payable = { status: string; currency: string; totalCents: number; paidCents: number };

export const payableOnline = (inv: Payable) =>
  (inv.status === "SENT" || inv.status === "PARTIALLY_PAID") && inv.currency === "USD" && balanceCents(inv) > 0 && stripeConfigured();

/** Signs in with an emailed link, then lands on this invoice. Carries no credential. */
export const loginPayButton = (invoiceId: string): PayButton => ({
  label: "Login to Pay Now",
  url: `${appBaseUrl()}/login?mode=link&next=/portal/invoices/${invoiceId}`,
});

/**
 * The button for an invoice going to the billing recipient. Login only if that address is the client's active portal
 * user (anyone else could not sign in); otherwise the direct pay link. Authorise the invoice before calling.
 */
export async function invoicePayButton(inv: Payable & { id: string; clientId: string; publicToken: string }): Promise<PayButton | null> {
  if (!payableOnline(inv)) return null;
  const [to, user] = await Promise.all([
    resolveRecipient(inv.clientId),
    db.user.findFirst({ where: { clientId: inv.clientId, role: "CLIENT", active: true }, select: { email: true } }),
  ]);
  if (to && user && user.email.toLowerCase() === to.toLowerCase()) return loginPayButton(inv.id);
  return { label: "Pay Now", url: payUrl(inv.publicToken) };
}
