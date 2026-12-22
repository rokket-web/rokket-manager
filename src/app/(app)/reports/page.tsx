import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtDateUtc } from "@/lib/format";
import { formatCents } from "@/lib/money";
import { isoDay, PRESETS, resolveRange } from "@/lib/reports";
import { bpsToPercent } from "@/lib/tax";
import { requireActor } from "@/server/authz/session";
import { salesReport, salesTaxReport } from "@/server/services/reports";

export const metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

export default async function ReportsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const actor = await requireActor(["ADMIN"]);
  const sp = await searchParams;
  const report = one(sp.report) === "tax" ? "tax" : "sales";
  const range = resolveRange({ range: one(sp.range), from: one(sp.from), to: one(sp.to) });
  const href = (over: Record<string, string>) => `/reports?${new URLSearchParams({ report, range: range.preset, ...over })}`;
  const pill = (active: boolean) => buttonVariants({ variant: active ? "default" : "outline", size: "sm" });
  const custom: Record<string, string> = range.preset === "custom" ? { from: isoDay(range.from), to: isoDay(range.to) } : {};

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Reports</h1>
      <nav aria-label="Report" className="flex gap-2">
        {(
          [
            ["sales", "Sales"],
            ["tax", "Sales tax collected"],
          ] as const
        ).map(([v, label]) => (
          <Link key={v} href={href({ report: v, ...custom })} aria-current={report === v ? "page" : undefined} className={pill(report === v)}>
            {label}
          </Link>
        ))}
      </nav>
      <div className="space-y-3">
        <nav aria-label="Period" className="flex flex-wrap gap-2">
          {PRESETS.filter(([v]) => v !== "custom").map(([v, label]) => (
            <Link key={v} href={href({ range: v })} aria-current={range.preset === v ? "page" : undefined} className={pill(range.preset === v)}>
              {label}
            </Link>
          ))}
        </nav>
        <form method="get" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="report" value={report} />
          <input type="hidden" name="range" value="custom" />
          <label className="text-muted-foreground text-sm">
            From
            <Input type="date" name="from" required defaultValue={isoDay(range.from)} />
          </label>
          <label className="text-muted-foreground text-sm">
            To
            <Input type="date" name="to" required defaultValue={isoDay(range.to)} />
          </label>
          <Button type="submit" variant="secondary">
            Apply custom dates
          </Button>
        </form>
        {range.error && (
          <p role="alert" className="text-destructive text-sm">
            {range.error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm font-medium">
            {fmtDateUtc(range.from)} to {fmtDateUtc(range.to)}
          </p>
          {(["csv", "pdf"] as const).map((format) => (
            <a
              key={format}
              href={`/api/reports?${new URLSearchParams({ report, range: range.preset, ...custom, format })}`}
              download
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Download {format.toUpperCase()}
            </a>
          ))}
        </div>
      </div>
      {report === "tax" ? <TaxReport data={await salesTaxReport(actor, range)} /> : <SalesReport data={await salesReport(actor, range)} />}
    </div>
  );
}

function TaxReport({ data }: { data: Awaited<ReturnType<typeof salesTaxReport>> }) {
  const { rows, totals } = data;
  return (
    <div className="space-y-4">
      <Stats
        items={[
          ["Sales tax collected", totals.taxCents],
          ["Taxable sales", totals.taxableCents],
          ["Non-taxable sales", totals.nonTaxableCents],
          ["Total received", totals.collectedCents],
        ]}
      />
      <p className="text-muted-foreground max-w-2xl text-sm">
        Based on payments received in this period, not invoices issued. A partial payment counts its share of the invoice&apos;s tax,
        and refunds are subtracted when they are made. Sales figures exclude tax.
      </p>
      <Table
        empty="No payments in this period."
        head={["Paid", "Invoice", "Client", "Rate", "Taxable", "Non-taxable", "Tax", "Received"]}
        numeric={4}
        rows={rows.map((r) => ({
          key: r.paymentId,
          cells: [
            fmtDateUtc(r.date),
            <InvoiceLink key="i" id={r.invoiceId} number={r.number} />,
            <ClientLink key="c" client={r.client} />,
            r.taxRateBps > 0 ? `${bpsToPercent(r.taxRateBps)}%` : "Exempt",
            formatCents(r.taxableCents),
            formatCents(r.nonTaxableCents),
            formatCents(r.taxCents),
            formatCents(r.collectedCents),
          ],
        }))}
      />
    </div>
  );
}

function SalesReport({ data }: { data: Awaited<ReturnType<typeof salesReport>> }) {
  const { sales, outstanding, voided, totals } = data;
  const today = new Date(`${isoDay(new Date())}T00:00:00Z`);
  return (
    <div className="space-y-6">
      <Stats
        items={[
          ["Invoiced sales", totals.salesCents],
          ["Payments received", totals.collectedCents],
          ["Outstanding today", totals.outstandingCents],
          ["Voided", totals.voidedCents],
        ]}
      />
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Sales ({sales.length})</h2>
        <p className="text-muted-foreground text-sm">
          Invoices issued in this period, excluding drafts and voided. Subtotal {formatCents(totals.salesSubtotalCents)}, tax{" "}
          {formatCents(totals.salesTaxCents)}.
        </p>
        <Table
          empty="No sales in this period."
          head={["Issued", "Invoice", "Client", "Subtotal", "Tax", "Total", "Paid"]}
          numeric={4}
          rows={sales.map((i) => ({
            key: i.id,
            cells: [
              fmtDateUtc(i.issueDate),
              <InvoiceLink key="i" id={i.id} number={i.number} />,
              <ClientLink key="c" client={i.client} />,
              formatCents(i.subtotalCents),
              formatCents(i.taxCents),
              formatCents(i.totalCents),
              formatCents(i.paidCents),
            ],
          }))}
        />
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Outstanding invoices ({outstanding.length})</h2>
        <p className="text-muted-foreground text-sm">Every unpaid balance as of today, whichever period is selected.</p>
        <Table
          empty="Nothing outstanding."
          head={["Due", "Invoice", "Client", "Total", "Balance"]}
          numeric={2}
          rows={outstanding.map((i) => ({
            key: i.id,
            cells: [
              <span key="d" className={i.dueDate && i.dueDate < today ? "text-destructive font-medium" : undefined}>
                {fmtDateUtc(i.dueDate)}
                {i.dueDate && i.dueDate < today ? " (overdue)" : ""}
              </span>,
              <InvoiceLink key="i" id={i.id} number={i.number} />,
              <ClientLink key="c" client={i.client} />,
              formatCents(i.totalCents),
              formatCents(i.balanceCents),
            ],
          }))}
        />
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Voided invoices ({voided.length})</h2>
        <p className="text-muted-foreground text-sm">Voided invoices that were issued in this period.</p>
        <Table
          empty="No voided invoices in this period."
          head={["Issued", "Invoice", "Client", "Voided", "Total"]}
          numeric={1}
          rows={voided.map((i) => ({
            key: i.id,
            cells: [
              fmtDateUtc(i.issueDate),
              <InvoiceLink key="i" id={i.id} number={i.number} />,
              <ClientLink key="c" client={i.client} />,
              fmtDateUtc(i.voidedAt),
              formatCents(i.totalCents),
            ],
          }))}
        />
      </section>
    </div>
  );
}

function Stats({ items }: { items: [string, number][] }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {items.map(([label, cents]) => (
        <div key={label} className="rounded-md border p-4">
          <dt className="text-muted-foreground text-sm">{label}</dt>
          <dd className="text-2xl font-semibold tabular-nums">{formatCents(cents)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The last `numeric` columns are right-aligned amounts. */
function Table({
  head,
  rows,
  numeric,
  empty,
}: {
  head: string[];
  rows: { key: string; cells: React.ReactNode[] }[];
  numeric: number;
  empty: string;
}) {
  if (rows.length === 0) return <p className="text-muted-foreground rounded-md border p-6 text-sm">{empty}</p>;
  const align = (i: number) => (i >= head.length - numeric ? "p-2 text-right tabular-nums" : "p-2");
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted/50">
          <tr>
            {head.map((h, i) => (
              <th key={h} className={align(i)}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t">
              {r.cells.map((c, i) => (
                <td key={head[i]} className={align(i)}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InvoiceLink({ id, number }: { id: string; number: string | null }) {
  return (
    <Link href={`/invoices/${id}`} className="font-medium hover:underline">
      {number ?? "Draft"}
    </Link>
  );
}

function ClientLink({ client }: { client: { id: string; name: string } }) {
  return (
    <Link href={`/clients/${client.id}`} className="hover:underline">
      {client.name}
    </Link>
  );
}
