import Link from "next/link";
import { BillingStatusBadge } from "@/components/billing/badges";
import { buttonVariants } from "@/components/ui/button";
import { formatCents } from "@/lib/money";
import { requireActor } from "@/server/authz/session";
import { listRecurring } from "@/server/services/recurring";

export const metadata = { title: "Recurring invoices" };
export const dynamic = "force-dynamic";

export default async function RecurringPage() {
  const actor = await requireActor(["ADMIN"]);
  const items = await listRecurring(actor);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-2xl font-semibold">Recurring invoices</h1>
        <Link href="/invoices" className={buttonVariants({ variant: "outline" })}>
          All invoices
        </Link>
        <Link href="/invoices/new?type=recurring" className={buttonVariants()}>
          New recurring invoice
        </Link>
      </div>
      {items.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">No recurring invoices yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="p-2">Client</th>
                <th className="p-2">Status</th>
                <th className="p-2 text-right">Per month</th>
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id} className="border-t">
                  <td className="p-2">
                    <Link href={`/invoices/recurring/${s.id}`} className="font-medium hover:underline">
                      {s.client.name}
                    </Link>
                  </td>
                  <td className="p-2">
                    <BillingStatusBadge status={s.status} />
                  </td>
                  <td className="p-2 text-right tabular-nums">{formatCents(s.totalCents, s.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
