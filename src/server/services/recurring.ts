import { randomBytes } from "node:crypto";
import type Stripe from "stripe";
import type { Prisma } from "@/generated/prisma/client";
import { fmtDateUtc } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { monthlyItems, signupSchedule, type RecurringLine } from "@/lib/recurring";
import { recurringInputSchema } from "@/lib/validation/billing";
import { audit } from "@/server/audit";
import { assertBilling } from "@/server/authz/billing";
import type { ActorLike } from "@/server/authz/clients";
import { db, withRetry } from "@/server/db";
import { ConflictError, NotFoundError } from "@/server/errors";
import { MailNotConfiguredError, escapeHtml, getMailer } from "@/server/mail";
import { appBaseUrl, getStripe, stripeConfigured } from "@/server/stripe";
import {
  assertProjectBelongsToClient,
  buildLines,
  logClientActivity,
  nextNumber,
  resolveRecipient,
  resolveTaxRateBps,
  type Tx,
} from "./billing-core";
import { recomputeInvoicePayments } from "./payments";
import { readCompanyProfile } from "./settings";

const STRIPE_MINIMUM_CENTS = 50;
const TOKEN = /^[\w-]{16,128}$/;

export const subscribeUrl = (token: string) => `${appBaseUrl()}/subscribe/${token}`;
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : (v?.id ?? null));
export const recurringLines = (s: { lines: Prisma.JsonValue }) => s.lines as unknown as RecurringLine[];

/** How the client will be charged if they sign up at `now`. */
function chargeSentence(billingDate: Date, now: Date): string {
  const s = signupSchedule(billingDate, now);
  if (s.kind === "now") return "You are charged when you sign up, then monthly on that date.";
  if (s.kind === "charge_then") return `You are charged when you sign up, then monthly from ${fmtDateUtc(s.at)}.`;
  return `Your first charge is on ${fmtDateUtc(s.at)}, then monthly on that date.`;
}

// ---------- admin ----------

export async function listRecurring(actor: ActorLike) {
  assertBilling(actor, "billing:read");
  return withRetry(() =>
    db.subscription.findMany({ orderBy: { createdAt: "desc" }, take: 500, include: { client: { select: { id: true, name: true } } } }),
  );
}

export async function getRecurring(actor: ActorLike, id: string) {
  assertBilling(actor, "billing:read");
  const s = await withRetry(() =>
    db.subscription.findUnique({
      where: { id },
      include: {
        client: { select: { id: true, name: true } },
        invoices: { orderBy: { createdAt: "desc" }, select: { id: true, number: true, status: true, totalCents: true, issueDate: true } },
      },
    }),
  );
  if (!s) throw new NotFoundError("Recurring invoice not found.");
  return s;
}

export async function createRecurring(actor: ActorLike, raw: unknown) {
  assertBilling(actor, "billing:write");
  const input = recurringInputSchema.parse(raw);
  const today = new Date(new Date().toISOString().slice(0, 10));
  const billingDate = input.billingDate ?? today;
  if (billingDate < today || billingDate.getTime() > today.getTime() + 365 * 86_400_000) {
    throw new ConflictError("Pick a billing date from today up to one year ahead.");
  }
  return db.$transaction(async (tx) => {
    await assertProjectBelongsToClient(tx, input.projectId, input.clientId);
    const calc = buildLines(input.lines, await resolveTaxRateBps(tx, input.clientId));
    if (calc.totalCents < STRIPE_MINIMUM_CENTS) throw new ConflictError("The monthly total must be at least $0.50.");
    const sub = await tx.subscription.create({
      data: {
        clientId: input.clientId,
        projectId: input.projectId,
        billingDate,
        notes: input.notes,
        terms: input.terms,
        lines: calc.rows,
        taxRateBps: calc.taxRateBps,
        subtotalCents: calc.subtotalCents,
        taxCents: calc.taxCents,
        totalCents: calc.totalCents,
        publicToken: randomBytes(24).toString("base64url"),
      },
    });
    await logClientActivity(tx, sub.clientId, actor.id, "recurring.created", `Recurring invoice created (${formatCents(sub.totalCents)}/month)`);
    await audit({ actorId: actor.id, action: "recurring.create", entity: "Subscription", entityId: sub.id }, tx);
    return sub;
  });
}

export async function deleteDraftRecurring(actor: ActorLike, id: string) {
  assertBilling(actor, "billing:write");
  await db.$transaction(async (tx) => {
    const { count } = await tx.subscription.deleteMany({ where: { id, status: "DRAFT" } });
    if (!count) throw new ConflictError("Only draft recurring invoices can be deleted. Cancel it instead.");
    await audit({ actorId: actor.id, action: "recurring.delete", entity: "Subscription", entityId: id }, tx);
  });
}

/** Email the signup link (also used to resend). Everything that can fail is checked before the status changes. */
export async function sendRecurring(actor: ActorLike, id: string): Promise<{ to: string }> {
  const sub = await getRecurring(actor, id);
  assertBilling(actor, "billing:write");
  if (sub.status !== "DRAFT" && sub.status !== "PENDING") throw new ConflictError("This client has already signed up, or it was canceled.");
  if (!stripeConfigured()) throw new ConflictError("Stripe is not configured yet, so nothing was sent.");
  let mailer;
  try {
    mailer = getMailer();
  } catch (e) {
    if (e instanceof MailNotConfiguredError) throw new ConflictError("Email is not configured yet, so nothing was sent.");
    throw e;
  }
  const to = await resolveRecipient(sub.clientId);
  if (!to) throw new ConflictError(`${sub.client.name} has no billing email. Add one on the client first.`);
  const company = await readCompanyProfile();
  const url = subscribeUrl(sub.publicToken);
  const lines = [
    `Hello ${sub.client.name},`,
    `${company.name} has set up monthly billing of ${formatCents(sub.totalCents, sub.currency)} for you:`,
    ...recurringLines(sub).map((l) => `- ${l.description}: ${formatCents(l.amountCents, sub.currency)}`),
    ...(sub.taxCents > 0 ? [`- Tax: ${formatCents(sub.taxCents, sub.currency)}`] : []),
    `Set up your payment details once on Stripe's secure page. ${chargeSentence(sub.billingDate, new Date())} It continues monthly until canceled; to cancel, contact us.`,
    ...(sub.terms ? [sub.terms] : []),
  ];
  const sign = `Thank you,\n${company.name}`;
  await db.subscription.updateMany({ where: { id, status: "DRAFT" }, data: { status: "PENDING", sentAt: new Date() } });
  const p = (l: string) => `<p style="margin:0 0 12px">${escapeHtml(l)}</p>`;
  await mailer.send({
    to,
    subject: `Set up your monthly payment to ${company.name}`,
    text: [...lines, `Set up monthly payment: ${url}`, sign].join("\n\n"),
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1f">${lines.map(p).join("")}<p style="margin:0 0 16px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#1a1a1f;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 22px;border-radius:6px">Set Up Monthly Payment</a></p>${sign.split("\n").map(p).join("")}</div>`,
    replyTo: company.email,
    log: { kind: "recurring_signup", clientId: sub.clientId, triggeredById: actor.id },
  });
  await db.$transaction(async (tx) => {
    await logClientActivity(tx, sub.clientId, actor.id, "recurring.emailed", `Monthly payment signup emailed to ${to}`);
    await audit({ actorId: actor.id, action: "recurring.email", entity: "Subscription", entityId: id, meta: { to } }, tx);
  });
  return { to };
}

/** Stop all future charges. Charges already taken stay as paid invoices. */
export async function cancelRecurring(actor: ActorLike, id: string) {
  assertBilling(actor, "billing:write");
  let sub = await getRecurring(actor, id);
  if (sub.status === "DRAFT") throw new ConflictError("This is still a draft. Delete it instead.");
  if (sub.status === "CANCELED") throw new ConflictError("This is already canceled.");

  // Close an unused signup page first, so it cannot start charging after the cancel.
  if (!sub.stripeSubscriptionId && sub.checkoutSessionId) {
    const stripe = getStripe();
    try {
      await stripe.checkout.sessions.expire(sub.checkoutSessionId);
    } catch {
      const s = await stripe.checkout.sessions.retrieve(sub.checkoutSessionId);
      if (s.status === "complete") await reconcileRecurring(id);
      else if (s.status !== "expired") throw new ConflictError("Could not close the signup page. Please try again.");
    }
    sub = await getRecurring(actor, id);
    const s = sub.stripeSubscriptionId ? null : await stripe.checkout.sessions.retrieve(sub.checkoutSessionId!);
    if (s?.status === "complete") throw new ConflictError("The client just signed up. Try again in a moment.");
  }
  if (sub.stripeSubscriptionId) await cancelAtStripe(sub.stripeSubscriptionId);

  await db.$transaction(async (tx) => {
    await tx.subscription.update({ where: { id }, data: { status: "CANCELED", canceledAt: new Date() } });
    await logClientActivity(tx, sub.clientId, actor.id, "recurring.canceled", `Monthly billing of ${formatCents(sub.totalCents)} canceled`);
    await audit({ actorId: actor.id, action: "recurring.cancel", entity: "Subscription", entityId: id }, tx);
  });
}

async function cancelAtStripe(stripeSubscriptionId: string) {
  const stripe = getStripe();
  try {
    await stripe.subscriptions.cancel(stripeSubscriptionId);
  } catch {
    const s = await stripe.subscriptions.retrieve(stripeSubscriptionId);
    if (s.status !== "canceled") throw new ConflictError("Stripe could not cancel it. Nothing was changed; please try again.");
  }
}

// ---------- signup (public, token-authorised) ----------

export async function publicRecurring(token: string) {
  if (!TOKEN.test(token)) return null;
  return db.subscription.findUnique({ where: { publicToken: token }, select: { id: true, status: true, totalCents: true, currency: true } });
}

export async function startSignup(token: string): Promise<{ url: string }> {
  if (!TOKEN.test(token)) throw new NotFoundError();
  const sub = await db.subscription.findUnique({ where: { publicToken: token } });
  if (!sub || sub.status === "DRAFT") throw new NotFoundError();
  if (sub.status === "CANCELED") throw new ConflictError("This monthly billing was canceled.");
  if (sub.status !== "PENDING") throw new ConflictError("Monthly payment is already set up.");
  const stripe = getStripe();
  if (sub.checkoutSessionId) {
    const existing = await stripe.checkout.sessions.retrieve(sub.checkoutSessionId);
    if (existing.status === "open" && existing.url) return { url: existing.url };
    if (existing.status === "complete") {
      await reconcileRecurring(sub.id);
      throw new ConflictError("Monthly payment is already set up.");
    }
  }
  const base = subscribeUrl(token);
  const now = new Date();
  const schedule = signupSchedule(sub.billingDate, now);
  const items = monthlyItems(recurringLines(sub), sub.taxRateBps, sub.taxCents);
  const unix = (d: Date) => Math.floor(d.getTime() / 1000);
  // A late signup pays this month as a one-time charge; the monthly price starts on the next billing day.
  const thisMonth =
    schedule.kind === "charge_then"
      ? items.map(({ quantity, price_data: { currency, unit_amount, product_data } }) => ({
          quantity,
          price_data: { currency, unit_amount, product_data },
        }))
      : [];
  const session = await stripe.checkout.sessions.create(
    {
      mode: "subscription",
      client_reference_id: sub.id,
      customer_email: (await resolveRecipient(sub.clientId)) ?? undefined,
      line_items: [...items, ...thisMonth],
      metadata: { subscriptionId: sub.id },
      subscription_data: {
        metadata: { subscriptionId: sub.id },
        ...(schedule.kind === "anchor" ? { billing_cycle_anchor: unix(schedule.at), proration_behavior: "none" as const } : {}),
        ...(schedule.kind === "trial" || schedule.kind === "charge_then" ? { trial_end: unix(schedule.at) } : {}),
      },
      // The page must not outlive the date it was built around.
      ...(schedule.kind === "anchor" && schedule.at.getTime() - now.getTime() < 23 * 3_600_000 ? { expires_at: unix(schedule.at) - 60 } : {}),
      success_url: `${base}/done?result=success`,
      cancel_url: `${base}/done?result=cancelled`,
    },
    // Two clicks at once get the same session, so a client cannot end up with two subscriptions.
    { idempotencyKey: `signup-${sub.id}-${sub.checkoutSessionId ?? "first"}` },
  );
  if (!session.url) throw new Error("Stripe returned no checkout URL");
  await db.subscription.update({ where: { id: sub.id }, data: { checkoutSessionId: session.id } });
  return { url: session.url };
}

// ---------- applying what Stripe tells us (webhook and page-load reconcile) ----------

/**
 * Mark signed up. Returns a Stripe subscription id that must be canceled: one that arrived after we canceled, or a
 * second one for the same record.
 */
async function activate(tx: Tx, id: string, stripeSubscriptionId: string, customerId: string | null): Promise<string | null> {
  await tx.$queryRaw`SELECT 1 FROM "Subscription" WHERE "id" = ${id} FOR UPDATE`;
  const sub = await tx.subscription.findUnique({ where: { id } });
  if (!sub) return null;
  if (sub.stripeSubscriptionId && sub.stripeSubscriptionId !== stripeSubscriptionId) {
    await audit({ action: "recurring.duplicate", entity: "Subscription", entityId: id, meta: { stripeSubscriptionId } }, tx);
    return stripeSubscriptionId;
  }
  const first = !sub.stripeSubscriptionId;
  await tx.subscription.update({
    where: { id },
    data: {
      stripeSubscriptionId,
      stripeCustomerId: customerId ?? sub.stripeCustomerId,
      ...(sub.status === "PENDING" ? { status: "ACTIVE", startedAt: new Date() } : {}),
    },
  });
  if (sub.status === "CANCELED") return stripeSubscriptionId;
  if (first) {
    await logClientActivity(tx, sub.clientId, null, "recurring.started", `Signed up for monthly billing (${formatCents(sub.totalCents)})`);
    await audit({ action: "recurring.start", entity: "Subscription", entityId: id, meta: { stripeSubscriptionId } }, tx);
  }
  return null;
}

/** One successful monthly charge becomes one numbered, paid invoice. Safe to call repeatedly for the same charge. */
async function recordCharge(tx: Tx, charge: Stripe.Invoice, paymentIntentId: string | null) {
  const details = charge.parent?.subscription_details;
  const stripeSubscriptionId = idOf(details?.subscription);
  if (!stripeSubscriptionId || !charge.id || charge.amount_paid <= 0) return;
  const found = await tx.subscription.findFirst({
    where: { OR: [{ stripeSubscriptionId }, { id: details?.metadata?.subscriptionId ?? "" }] },
    select: { id: true },
  });
  if (!found) return;
  await tx.$queryRaw`SELECT 1 FROM "Subscription" WHERE "id" = ${found.id} FOR UPDATE`;
  if (await tx.invoice.findUnique({ where: { stripeInvoiceId: charge.id }, select: { id: true } })) return;
  const sub = await tx.subscription.findUniqueOrThrow({ where: { id: found.id } });

  const paidAt = new Date((charge.status_transitions?.paid_at ?? charge.created) * 1000);
  const day = new Date(Date.UTC(paidAt.getUTCFullYear(), paidAt.getUTCMonth(), paidAt.getUTCDate()));
  const number = await nextNumber(tx, "INV");
  const inv = await tx.invoice.create({
    data: {
      number,
      clientId: sub.clientId,
      projectId: sub.projectId,
      subscriptionId: sub.id,
      stripeInvoiceId: charge.id,
      status: "SENT",
      currency: sub.currency,
      notes: sub.notes,
      terms: sub.terms,
      issueDate: day,
      dueDate: day,
      sentAt: paidAt,
      publicToken: randomBytes(24).toString("base64url"),
      taxRateBps: sub.taxRateBps,
      subtotalCents: sub.subtotalCents,
      taxCents: sub.taxCents,
      totalCents: sub.totalCents,
      lines: { create: recurringLines(sub) as unknown as Prisma.InvoiceLineCreateWithoutInvoiceInput[] },
    },
  });
  await tx.payment.create({
    data: {
      invoiceId: inv.id,
      method: "STRIPE",
      status: "SUCCEEDED",
      amountCents: charge.amount_paid,
      currency: sub.currency,
      paidAt,
      stripePaymentIntentId: paymentIntentId,
    },
  });
  await recomputeInvoicePayments(tx, inv.id);
  if (sub.status === "PAST_DUE") await tx.subscription.update({ where: { id: sub.id }, data: { status: "ACTIVE" } });
  await logClientActivity(tx, sub.clientId, null, "invoice.payment", `Monthly charge of ${formatCents(charge.amount_paid, sub.currency)} paid (${number})`);
  await audit(
    {
      action: "recurring.charge",
      entity: "Invoice",
      entityId: inv.id,
      meta: { subscriptionId: sub.id, amountCents: charge.amount_paid, ...(charge.amount_paid !== sub.totalCents ? { expected: sub.totalCents } : {}) },
    },
    tx,
  );
}

/** The payment intent behind a Stripe invoice, needed so refunds can be matched to our payment row. */
export async function chargePaymentIntent(stripeInvoiceId: string): Promise<string | null> {
  const list = await getStripe().invoicePayments.list({ invoice: stripeInvoiceId, status: "paid", limit: 1 });
  return idOf(list.data[0]?.payment.payment_intent);
}

export const recurringEventTypes = ["invoice.paid", "invoice.payment_failed", "customer.subscription.deleted"] as const;

/** Apply one event inside the caller's transaction. Returns a Stripe subscription to cancel after commit, if any. */
export async function applyRecurringEvent(tx: Tx, event: Stripe.Event, paymentIntentId: string | null): Promise<string | null> {
  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object;
      const id = s.metadata?.subscriptionId;
      const stripeId = idOf(s.subscription);
      return id && stripeId ? activate(tx, id, stripeId, idOf(s.customer)) : null;
    }
    case "invoice.paid": {
      const details = event.data.object.parent?.subscription_details;
      const id = details?.metadata?.subscriptionId;
      const stripeId = idOf(details?.subscription);
      // The first charge can arrive before the checkout event.
      const cancel = id && stripeId ? await activate(tx, id, stripeId, idOf(event.data.object.customer)) : null;
      await recordCharge(tx, event.data.object, paymentIntentId);
      return cancel;
    }
    case "invoice.payment_failed": {
      const stripeId = idOf(event.data.object.parent?.subscription_details?.subscription);
      if (stripeId) await tx.subscription.updateMany({ where: { stripeSubscriptionId: stripeId, status: "ACTIVE" }, data: { status: "PAST_DUE" } });
      return null;
    }
    case "customer.subscription.deleted":
      await tx.subscription.updateMany({
        where: { stripeSubscriptionId: event.data.object.id, status: { not: "CANCELED" } },
        data: { status: "CANCELED", canceledAt: new Date() },
      });
      return null;
    default:
      return null;
  }
}

export async function cancelStray(stripeSubscriptionId: string | null) {
  if (!stripeSubscriptionId) return;
  try {
    await cancelAtStripe(stripeSubscriptionId);
  } catch {
    console.error("[recurring] cancel in the Stripe dashboard:", stripeSubscriptionId);
  }
}

/**
 * Ask Stripe for the current state and record any charge we are missing, so things are right even if a webhook is slow
 * or not set up. Never throws.
 */
export async function reconcileRecurring(id: string): Promise<void> {
  if (!stripeConfigured()) return;
  try {
    const stripe = getStripe();
    let sub = await db.subscription.findUnique({ where: { id } });
    if (!sub) return;
    if (!sub.stripeSubscriptionId && sub.checkoutSessionId) {
      const s = await stripe.checkout.sessions.retrieve(sub.checkoutSessionId);
      const stripeId = idOf(s.subscription);
      if (s.status === "complete" && stripeId) {
        await cancelStray(await db.$transaction((tx) => activate(tx, id, stripeId, idOf(s.customer))));
        sub = await db.subscription.findUniqueOrThrow({ where: { id } });
      }
    }
    if (!sub.stripeSubscriptionId) return;
    const charges = await stripe.invoices.list({ subscription: sub.stripeSubscriptionId, status: "paid", limit: 24 });
    for (const charge of [...charges.data].reverse()) {
      if (!charge.id || (await db.invoice.findUnique({ where: { stripeInvoiceId: charge.id }, select: { id: true } }))) continue;
      const pi = await chargePaymentIntent(charge.id);
      await db.$transaction((tx) => recordCharge(tx, charge, pi));
    }
    const remote = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
    const status =
      remote.status === "canceled" ? "CANCELED" : remote.status === "past_due" || remote.status === "unpaid" ? "PAST_DUE" : remote.status === "active" || remote.status === "trialing" ? "ACTIVE" : null;
    if (status) {
      await db.subscription.updateMany({
        where: { id, status: { notIn: ["CANCELED", status] } },
        data: { status, ...(status === "CANCELED" ? { canceledAt: new Date() } : {}) },
      });
    }
  } catch (e) {
    console.error("[recurring reconcile]", e instanceof Error ? e.name : e);
  }
}

export async function refreshRecurring(actor: ActorLike, id: string) {
  assertBilling(actor, "billing:read");
  await reconcileRecurring(id);
}
