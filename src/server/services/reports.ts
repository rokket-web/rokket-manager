import { splitPayments, type Range, type TaxSplit } from "@/lib/reports";
import { assertBilling } from "@/server/authz/billing";
import type { ActorLike } from "@/server/authz/clients";
import { db, withRetry } from "@/server/db";

const client = { select: { id: true, name: true } } as const;

/** Money received in the period (refunds negative), each split into tax and sales. */
async function collectedRows(range: Range) {
  // paidAt is always set on succeeded payments; createdAt covers any row without it.
  const inRange = { gte: range.from, lt: range.end };
  const invoices = await withRetry(() =>
    db.invoice.findMany({
      where: { payments: { some: { status: "SUCCEEDED", OR: [{ paidAt: inRange }, { paidAt: null, createdAt: inRange }] } } },
      select: {
        id: true,
        number: true,
        taxRateBps: true,
        taxCents: true,
        totalCents: true,
        client,
        lines: { where: { taxable: true }, select: { amountCents: true } },
        payments: { where: { status: "SUCCEEDED" }, select: { id: true, amountCents: true, paidAt: true, createdAt: true } },
      },
    }),
  );
  return invoices
    .flatMap((inv) => {
      const payments = inv.payments
        .map((p) => ({ ...p, date: p.paidAt ?? p.createdAt }))
        .sort((a, b) => a.date.getTime() - b.date.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
      // A zero rate (exempt client) means nothing on the invoice was taxable.
      const taxableCents = inv.taxRateBps > 0 ? inv.lines.reduce((s, l) => s + l.amountCents, 0) : 0;
      const splits = splitPayments(
        { totalCents: inv.totalCents, taxCents: inv.taxCents, taxableCents },
        payments.map((p) => p.amountCents),
      );
      return payments.map((p, i) => ({
        ...splits[i],
        paymentId: p.id,
        date: p.date,
        invoiceId: inv.id,
        number: inv.number,
        client: inv.client,
        taxRateBps: inv.taxRateBps,
      }));
    })
    .filter((r) => r.date >= range.from && r.date < range.end)
    .sort((a, b) => a.date.getTime() - b.date.getTime() || (a.number ?? "").localeCompare(b.number ?? ""));
}

function sumSplits(rows: TaxSplit[]): TaxSplit {
  const total: TaxSplit = { collectedCents: 0, taxCents: 0, taxableCents: 0, nonTaxableCents: 0 };
  for (const r of rows) {
    total.collectedCents += r.collectedCents;
    total.taxCents += r.taxCents;
    total.taxableCents += r.taxableCents;
    total.nonTaxableCents += r.nonTaxableCents;
  }
  return total;
}

export async function salesTaxReport(actor: ActorLike, range: Range) {
  assertBilling(actor, "billing:read");
  const rows = await collectedRows(range);
  return { rows, totals: sumSplits(rows) };
}

/**
 * Sales = invoices issued in the period (not draft or void). Voided = void invoices issued in the period.
 * Outstanding = every unpaid balance today, whatever the period.
 */
export async function salesReport(actor: ActorLike, range: Range) {
  assertBilling(actor, "billing:read");
  const issued = { gte: range.from, lt: range.end };
  const select = {
    id: true,
    number: true,
    status: true,
    issueDate: true,
    dueDate: true,
    subtotalCents: true,
    taxCents: true,
    totalCents: true,
    paidCents: true,
    client,
  } as const;
  const [sales, open, voided] = await withRetry(() =>
    db.$transaction([
      db.invoice.findMany({ where: { status: { in: ["SENT", "PARTIALLY_PAID", "PAID"] }, issueDate: issued }, select, orderBy: [{ issueDate: "asc" }, { number: "asc" }] }),
      db.invoice.findMany({ where: { status: { in: ["SENT", "PARTIALLY_PAID"] } }, select, orderBy: [{ dueDate: "asc" }, { number: "asc" }] }),
      db.invoice.findMany({ where: { status: "VOID", issueDate: issued }, select, orderBy: [{ issueDate: "asc" }, { number: "asc" }] }),
    ]),
  );
  const voidLog = await withRetry(() =>
    db.auditLog.findMany({
      where: { action: "invoice.void", entityId: { in: voided.map((v) => v.id) } },
      select: { entityId: true, createdAt: true },
    }),
  );
  const voidedAt = new Map(voidLog.map((l) => [l.entityId, l.createdAt]));
  const outstanding = open.map((i) => ({ ...i, balanceCents: i.totalCents - i.paidCents })).filter((i) => i.balanceCents > 0);
  const collected = sumSplits(await collectedRows(range));
  const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    sales,
    outstanding,
    voided: voided.map((v) => ({ ...v, voidedAt: voidedAt.get(v.id) ?? null })),
    totals: {
      salesSubtotalCents: sum(sales, (i) => i.subtotalCents),
      salesTaxCents: sum(sales, (i) => i.taxCents),
      salesCents: sum(sales, (i) => i.totalCents),
      collectedCents: collected.collectedCents,
      outstandingCents: sum(outstanding, (i) => i.balanceCents),
      voidedCents: sum(voided, (i) => i.totalCents),
    },
  };
}
