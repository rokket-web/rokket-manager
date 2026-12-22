import { db } from "@/server/db";
import { audit } from "@/server/audit";
import type { ActorLike } from "@/server/authz/clients";
import { assertBilling } from "@/server/authz/billing";
import { ConflictError } from "@/server/errors";
import { MailNotConfiguredError, escapeHtml, getMailer, type Mailer } from "@/server/mail";
import { ONLINE_PAYMENT_NOTE, balanceCents } from "@/lib/billing";
import { fmtDateUtc } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { renderInvoicePdf, renderQuotePdf } from "./billing-docs";
import { logClientActivity, resolveRecipient } from "./billing-core";
import { getInvoice, markInvoiceSent } from "./invoices";
import type { PayButton } from "./pay-button";
import { getQuote, markQuoteRevisionSent, markQuoteSent } from "./quotes";

export type SendResult = { emailed: boolean; to: string | null; error?: string };

function mailerOrThrow(): Mailer {
  try {
    return getMailer();
  } catch (e) {
    if (e instanceof MailNotConfiguredError) throw new ConflictError("Email is not configured yet, so nothing was sent.");
    throw e;
  }
}

async function recipientOrThrow(clientId: string, clientName: string): Promise<string> {
  const to = await resolveRecipient(clientId);
  if (!to) throw new ConflictError(`${clientName} has no billing email. Add one on the client first.`);
  return to;
}

function wrapHtml(lines: string[]): string {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1f">${lines
    .map((l) => (l ? `<p style="margin:0 0 12px">${escapeHtml(l)}</p>` : ""))
    .join("")}</div>`;
}

function buttonHtml({ label, url }: PayButton): string {
  return `<p style="margin:0 0 16px"><a href="${escapeHtml(url)}" style="display:inline-block;background:#1a1a1f;color:#ffffff;text-decoration:none;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;padding:11px 22px;border-radius:6px">${escapeHtml(label)}</a></p>`;
}

// ---------- invoices ----------

async function deliverInvoice(actor: ActorLike, id: string, mailer: Mailer, to: string): Promise<void> {
  const { bytes, filename, inv, company, payButton } = await renderInvoicePdf(actor, id);
  const lines = [
    `Hello ${inv.client.name},`,
    `Please find invoice ${inv.number} attached. Amount due: ${formatCents(balanceCents(inv), inv.currency)}, due ${fmtDateUtc(inv.dueDate)}.`,
    ...(company.paymentInstructions ? [company.paymentInstructions] : []),
    `Thank you,\n${company.name}`,
  ];
  const note = payButton ? `${ONLINE_PAYMENT_NOTE.title} ${ONLINE_PAYMENT_NOTE.body}` : null;
  // The note and button sit together, right after the amount due.
  const [before, after] = [lines.slice(0, 2), lines.slice(2)];
  await mailer.send({
    to,
    subject: `Invoice ${inv.number} from ${company.name}`,
    text: [...before, ...(payButton ? [note!, `${payButton.label}: ${payButton.url}`] : []), ...after].join("\n\n"),
    html: wrapHtml([...before, ...(note ? [note] : [])]) + (payButton ? buttonHtml(payButton) : "") + wrapHtml(after.flatMap((l) => l.split("\n"))),
    replyTo: company.email,
    attachments: [{ filename, content: bytes, contentType: "application/pdf" }],
    log: { kind: "invoice", clientId: inv.clientId, triggeredById: actor.id },
  });
  await db.$transaction(async (tx) => {
    await logClientActivity(tx, inv.clientId, actor.id, "invoice.emailed", `Invoice ${inv.number} emailed to ${to}`);
    await audit({ actorId: actor.id, action: "invoice.email", entity: "Invoice", entityId: id, meta: { to } }, tx);
  });
}

/**
 * DRAFT -> SENT, then email. Recipient and mail config are checked BEFORE the invoice is locked,
 * so the common failures leave it a draft. A delivery failure after locking is reported, and Resend works.
 */
export async function sendInvoice(actor: ActorLike, id: string): Promise<SendResult> {
  assertBilling(actor, "billing:write");
  const inv = await getInvoice(actor, id);
  if (inv.status !== "DRAFT") throw new ConflictError("This invoice has already been sent.");
  const to = await recipientOrThrow(inv.clientId, inv.client.name);
  const mailer = mailerOrThrow();
  await markInvoiceSent(actor, id);
  try {
    await deliverInvoice(actor, id, mailer, to);
    return { emailed: true, to };
  } catch (e) {
    console.error("[invoice email]", e instanceof Error ? e.name : e);
    return { emailed: false, to, error: "The invoice was marked sent but the email failed. Use Resend email." };
  }
}

export async function resendInvoice(actor: ActorLike, id: string): Promise<SendResult> {
  assertBilling(actor, "billing:write");
  const inv = await getInvoice(actor, id);
  if (inv.status !== "SENT" && inv.status !== "PARTIALLY_PAID") {
    throw new ConflictError("Only sent, unpaid invoices can be emailed.");
  }
  const to = await recipientOrThrow(inv.clientId, inv.client.name);
  const mailer = mailerOrThrow();
  try {
    await deliverInvoice(actor, id, mailer, to);
    return { emailed: true, to };
  } catch (e) {
    console.error("[invoice email]", e instanceof Error ? e.name : e);
    return { emailed: false, to, error: "The email could not be sent. Please try again." };
  }
}

// ---------- quotes ----------

async function deliverQuote(
  actor: ActorLike,
  id: string,
  mailer: Mailer,
  to: string,
  opts: { revised?: boolean; note?: string | null } = {},
): Promise<void> {
  const { bytes, filename, quote, company } = await renderQuotePdf(actor, id);
  const lines = [
    `Hello ${quote.client.name},`,
    opts.revised
      ? `Thank you for your feedback. Please find the revised quote ${quote.number}${quote.title ? ` (${quote.title})` : ""} attached. Total: ${formatCents(quote.totalCents, quote.currency)}, valid until ${fmtDateUtc(quote.validUntil)}.`
      : `Please find quote ${quote.number}${quote.title ? ` (${quote.title})` : ""} attached. Total: ${formatCents(quote.totalCents, quote.currency)}, valid until ${fmtDateUtc(quote.validUntil)}.`,
    ...(opts.note ? [`Note from us: ${opts.note}`] : []),
    "Reply to this email to accept or ask any questions.",
    `Thank you,\n${company.name}`,
  ];
  await mailer.send({
    to,
    subject: `${opts.revised ? "Revised quote" : "Quote"} ${quote.number} from ${company.name}`,
    text: lines.join("\n\n"),
    html: wrapHtml(lines.flatMap((l) => l.split("\n"))),
    replyTo: company.email,
    attachments: [{ filename, content: bytes, contentType: "application/pdf" }],
    log: { kind: "quote", clientId: quote.clientId, triggeredById: actor.id },
  });
  await db.$transaction(async (tx) => {
    await logClientActivity(tx, quote.clientId, actor.id, "quote.emailed", `Quote ${quote.number} emailed to ${to}`);
    await audit({ actorId: actor.id, action: "quote.email", entity: "Quote", entityId: id, meta: { to } }, tx);
  });
}

export async function sendQuote(actor: ActorLike, id: string): Promise<SendResult> {
  assertBilling(actor, "billing:write");
  const q = await getQuote(actor, id);
  if (q.status !== "DRAFT") throw new ConflictError("This quote has already been sent.");
  const to = await recipientOrThrow(q.clientId, q.client.name);
  const mailer = mailerOrThrow();
  await markQuoteSent(actor, id);
  try {
    await deliverQuote(actor, id, mailer, to);
    return { emailed: true, to };
  } catch (e) {
    console.error("[quote email]", e instanceof Error ? e.name : e);
    return { emailed: false, to, error: "The quote was marked sent but the email failed. Use Resend email." };
  }
}

/** The client asked for edits and the admin has revised the quote: mark it SENT again and email the new PDF. */
export async function sendRevisedQuote(actor: ActorLike, id: string, rawNote: unknown): Promise<SendResult> {
  assertBilling(actor, "billing:write");
  const q = await getQuote(actor, id);
  if (q.status !== "CHANGES_REQUESTED") throw new ConflictError("This quote is not waiting for a revision.");
  const to = await recipientOrThrow(q.clientId, q.client.name);
  const mailer = mailerOrThrow();
  const { note } = await markQuoteRevisionSent(actor, id, rawNote);
  try {
    await deliverQuote(actor, id, mailer, to, { revised: true, note });
    return { emailed: true, to };
  } catch (e) {
    console.error("[quote email]", e instanceof Error ? e.name : e);
    return { emailed: false, to, error: "The revised quote was sent in the portal but the email failed. Use Resend email." };
  }
}

export async function resendQuote(actor: ActorLike, id: string): Promise<SendResult> {
  assertBilling(actor, "billing:write");
  const q = await getQuote(actor, id);
  if (q.status !== "SENT") throw new ConflictError("Only sent quotes can be emailed.");
  const to = await recipientOrThrow(q.clientId, q.client.name);
  const mailer = mailerOrThrow();
  try {
    await deliverQuote(actor, id, mailer, to);
    return { emailed: true, to };
  } catch (e) {
    console.error("[quote email]", e instanceof Error ? e.name : e);
    return { emailed: false, to, error: "The email could not be sent. Please try again." };
  }
}
