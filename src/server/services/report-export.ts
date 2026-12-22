import Papa from "papaparse";
import { safeCell } from "@/lib/csv";
import { fmtDateUtc } from "@/lib/format";
import { isoDay, type Range } from "@/lib/reports";
import { bpsToPercent } from "@/lib/tax";
import type { ActorLike } from "@/server/authz/clients";
import { salesReport, salesTaxReport } from "./reports";

export type ReportKind = "sales" | "tax";
export type Cell = string | Date | { cents: number } | null;
export type ReportSection = { heading: string; note?: string; columns: string[]; rows: Cell[][]; empty: string };
export type ReportDoc = { title: string; period: string; slug: string; summary: [string, number][]; sections: ReportSection[] };

const money = (cents: number): Cell => ({ cents });

/** One layout for both download formats. Authorization happens in the report queries. */
export async function buildReportDoc(actor: ActorLike, kind: ReportKind, range: Range): Promise<ReportDoc> {
  const base = {
    period: `${fmtDateUtc(range.from)} to ${fmtDateUtc(range.to)}`,
    slug: `${kind === "tax" ? "sales-tax" : "sales"}-${isoDay(range.from)}-to-${isoDay(range.to)}`,
  };
  if (kind === "tax") {
    const { rows, totals } = await salesTaxReport(actor, range);
    return {
      ...base,
      title: "Sales tax collected",
      summary: [
        ["Sales tax collected", totals.taxCents],
        ["Taxable sales", totals.taxableCents],
        ["Non-taxable sales", totals.nonTaxableCents],
        ["Total received", totals.collectedCents],
      ],
      sections: [
        {
          heading: "Payments",
          note: "Based on payments received in this period. Refunds are negative. Sales figures exclude tax.",
          columns: ["Paid", "Invoice", "Client", "Rate", "Taxable", "Non-taxable", "Tax", "Received"],
          empty: "No payments in this period.",
          rows: rows.map((r) => [
            r.date,
            r.number,
            r.client.name,
            r.taxRateBps > 0 ? `${bpsToPercent(r.taxRateBps)}%` : "Exempt",
            money(r.taxableCents),
            money(r.nonTaxableCents),
            money(r.taxCents),
            money(r.collectedCents),
          ]),
        },
      ],
    };
  }
  const { sales, outstanding, voided, totals } = await salesReport(actor, range);
  return {
    ...base,
    title: "Sales report",
    summary: [
      ["Invoiced sales", totals.salesCents],
      ["Sales tax invoiced", totals.salesTaxCents],
      ["Payments received", totals.collectedCents],
      ["Outstanding today", totals.outstandingCents],
      ["Voided", totals.voidedCents],
    ],
    sections: [
      {
        heading: "Sales",
        note: "Invoices issued in this period, excluding drafts and voided.",
        columns: ["Issued", "Invoice", "Client", "Subtotal", "Tax", "Total", "Paid"],
        empty: "No sales in this period.",
        rows: sales.map((i) => [
          i.issueDate,
          i.number,
          i.client.name,
          money(i.subtotalCents),
          money(i.taxCents),
          money(i.totalCents),
          money(i.paidCents),
        ]),
      },
      {
        heading: "Outstanding invoices",
        note: "Every unpaid balance as of today, whichever period is selected.",
        columns: ["Due", "Invoice", "Client", "Total", "Balance"],
        empty: "Nothing outstanding.",
        rows: outstanding.map((i) => [i.dueDate, i.number, i.client.name, money(i.totalCents), money(i.balanceCents)]),
      },
      {
        heading: "Voided invoices",
        note: "Voided invoices that were issued in this period.",
        columns: ["Issued", "Invoice", "Client", "Voided", "Total"],
        empty: "No voided invoices in this period.",
        rows: voided.map((i) => [i.issueDate, i.number, i.client.name, i.voidedAt, money(i.totalCents)]),
      },
    ],
  };
}

/** Plain decimals (no symbol or thousands separators) so spreadsheets treat them as numbers. */
const decimal = (cents: number) => (cents / 100).toFixed(2);

export function reportCsv(doc: ReportDoc): string {
  const cell = (c: Cell) => (c === null ? "" : typeof c === "string" ? safeCell(c) : c instanceof Date ? isoDay(c) : decimal(c.cents));
  const rows: string[][] = [[doc.title], ["Period", doc.period], [], ...doc.summary.map(([label, cents]) => [label, decimal(cents)])];
  for (const s of doc.sections) {
    rows.push([], [s.heading], s.columns, ...s.rows.map((r) => r.map(cell)));
  }
  return Papa.unparse(rows, { newline: "\r\n" });
}
