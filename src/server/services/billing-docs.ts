import { ONLINE_PAYMENT_NOTE } from "@/lib/billing";
import { invoicePayButton, type PayButton } from "./pay-button";
import type { ActorLike } from "@/server/authz/clients";
import { renderPdf, type PdfDocData } from "@/server/pdf/render";
import { fmtDateUtc } from "@/lib/format";
import { getInvoice } from "./invoices";
import { getQuote } from "./quotes";
import { readCompanyLogo, readCompanyProfile } from "./settings";
import type { CompanyProfile } from "@/lib/validation/settings";

type ClientAddr = {
  name: string;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  billingEmail: string | null;
  email: string | null;
};

function fromParty(c: CompanyProfile) {
  return {
    name: c.name,
    lines: [...(c.address ? c.address.split("\n") : []), ...[c.email, c.phone].filter((x): x is string => !!x)],
  };
}

/**
 * The logo for the (white) PDF page: the light-theme logo, else the dark one. WebP is converted to PNG
 * because pdf-lib only embeds PNG/JPEG. Any failure just means no logo; it never blocks the document.
 */
async function loadPdfLogo(): Promise<PdfDocData["logo"]> {
  try {
    const logo = (await readCompanyLogo("light")) ?? (await readCompanyLogo("dark"));
    if (!logo) return null;
    if (logo.contentType === "image/png") return { bytes: logo.bytes, type: "png" };
    if (logo.contentType === "image/jpeg") return { bytes: logo.bytes, type: "jpeg" };
    const sharp = (await import("sharp")).default;
    return { bytes: await sharp(logo.bytes).png().toBuffer(), type: "png" };
  } catch {
    return null;
  }
}

function toParty(c: ClientAddr) {
  const cityLine = [c.city, [c.state, c.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return {
    name: c.name,
    lines: [c.addressLine1, c.addressLine2, cityLine, c.country, c.billingEmail ?? c.email].filter((x): x is string => !!x),
  };
}

type InvoiceForPdf = Awaited<ReturnType<typeof getInvoice>>;
type QuoteForPdf = Awaited<ReturnType<typeof getQuote>>;

/** Pure: build the PDF for an already-authorised, already-loaded invoice (admin or the owning portal client). */
export async function invoicePdfBytes(
  inv: Pick<InvoiceForPdf, "number" | "currency" | "client" | "issueDate" | "dueDate" | "lines" | "taxRateBps" | "subtotalCents" | "taxCents" | "totalCents" | "paidCents" | "notes" | "terms">,
  company: CompanyProfile,
  payButton: PayButton | null,
) {
  const data: PdfDocData = {
    kind: "INVOICE",
    number: inv.number,
    title: null,
    currency: inv.currency,
    from: fromParty(company),
    to: toParty(inv.client),
    meta: [
      ["Issued", fmtDateUtc(inv.issueDate)],
      ["Due", fmtDateUtc(inv.dueDate)],
    ],
    lines: inv.lines,
    taxRateBps: inv.taxRateBps,
    subtotalCents: inv.subtotalCents,
    taxCents: inv.taxCents,
    totalCents: inv.totalCents,
    paidCents: inv.paidCents,
    notes: inv.notes,
    terms: inv.terms,
    footer: company.paymentInstructions,
    paymentNote: payButton ? ONLINE_PAYMENT_NOTE : null,
    payButton,
    logo: await loadPdfLogo(),
  };
  return renderPdf(data);
}

export async function quotePdfBytes(
  q: Pick<QuoteForPdf, "number" | "title" | "currency" | "client" | "sentAt" | "createdAt" | "validUntil" | "lines" | "taxRateBps" | "subtotalCents" | "taxCents" | "totalCents" | "notes" | "terms">,
  company: CompanyProfile,
) {
  const data: PdfDocData = {
    kind: "QUOTE",
    number: q.number,
    title: q.title,
    currency: q.currency,
    from: fromParty(company),
    to: toParty(q.client),
    meta: [
      ["Date", fmtDateUtc(q.sentAt ?? q.createdAt)],
      ["Valid until", fmtDateUtc(q.validUntil)],
    ],
    lines: q.lines,
    taxRateBps: q.taxRateBps,
    subtotalCents: q.subtotalCents,
    taxCents: q.taxCents,
    totalCents: q.totalCents,
    notes: q.notes,
    terms: q.terms,
    footer: null,
    logo: await loadPdfLogo(),
  };
  return renderPdf(data);
}

export async function renderInvoicePdf(actor: ActorLike, id: string) {
  const inv = await getInvoice(actor, id);
  const company = await readCompanyProfile();
  const payButton = await invoicePayButton(inv);
  return { bytes: await invoicePdfBytes(inv, company, payButton), filename: `${inv.number ?? "invoice-draft"}.pdf`, inv, company, payButton };
}

export async function renderQuotePdf(actor: ActorLike, id: string) {
  const q = await getQuote(actor, id);
  const company = await readCompanyProfile();
  return { bytes: await quotePdfBytes(q, company), filename: `${q.number ?? "quote-draft"}.pdf`, quote: q, company };
}
