import Link from "next/link";
import { BillingStatusBadge } from "@/components/billing/badges";
import { ConfirmButton } from "@/components/billing/confirm-button";
import { LinesTable } from "@/components/billing/doc-view";
import { formatCents } from "@/lib/money";
import { fmtDateUtc } from "@/lib/format";
import { orNotFound } from "@/lib/not-found";
import { requireActor } from "@/server/authz/session";
import { getRecurring, recurringLines, refreshRecurring, subscribeUrl } from "@/server/services/recurring";
import { cancelRecurringAction, deleteRecurringAction, sendRecurringAction } from "../actions";

export const metadata = { title: "Recurring invoice" };
export const dynamic = "force-dynamic";

export default async function RecurringDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const actor = await requireActor(["ADMIN"]);
  await refreshRecurring(actor, id); // pick up signups and charges from Stripe first
  const s = await orNotFound(getRecurring(actor, id));
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{formatCents(s.totalCents, s.currency)} per month</h1>
          <BillingStatusBadge status={s.status} />
        </div>
        <p className="text-muted-foreground text-sm">
          <Link href={`/clients/${s.client.id}`} className="underline">
            {s.client.name}
          </Link>
          {` · Billing date ${fmtDateUtc(s.billingDate)}`}
          {s.startedAt && ` · Signed up ${fmtDateUtc(s.startedAt)}`}
          {s.canceledAt && ` · Canceled ${fmtDateUtc(s.canceledAt)}`}
        </p>
      </div>
      {sp.notice && (
        <p role="status" className="text-sm">
          {sp.notice}
        </p>
      )}
      {sp.error && (
        <p role="alert" className="text-destructive text-sm">
          {sp.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {(s.status === "DRAFT" || s.status === "PENDING") && (
          <ConfirmButton
            action={sendRecurringAction.bind(null, id)}
            label={s.status === "DRAFT" ? "Send signup link" : "Resend signup link"}
            prompt="Email the client the link to set up monthly payment?"
          />
        )}
        {s.status === "DRAFT" && (
          <ConfirmButton action={deleteRecurringAction.bind(null, id)} label="Delete draft" prompt="Delete this draft?" destructive />
        )}
        {(s.status === "PENDING" || s.status === "ACTIVE" || s.status === "PAST_DUE") && (
          <ConfirmButton
            action={cancelRecurringAction.bind(null, id)}
            label="Cancel monthly billing"
            prompt="Stop all future charges? This cannot be undone."
            destructive
          />
        )}
      </div>
      {s.status === "PENDING" && <p className="text-muted-foreground text-sm break-all">Signup link: {subscribeUrl(s.publicToken)}</p>}

      <LinesTable
        lines={recurringLines(s).map((l, i) => ({ ...l, id: String(i) }))}
        currency={s.currency}
        subtotalCents={s.subtotalCents}
        taxCents={s.taxCents}
        totalCents={s.totalCents}
        taxRateBps={s.taxRateBps}
      />

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Charges</h2>
        {s.invoices.length === 0 ? (
          <p className="text-muted-foreground text-sm">No charges yet.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {s.invoices.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3">
                <Link href={`/invoices/${i.id}`} className="font-medium underline">
                  {i.number}
                </Link>
                <span>{fmtDateUtc(i.issueDate)}</span>
                <span className="tabular-nums">{formatCents(i.totalCents, s.currency)}</span>
                <BillingStatusBadge status={i.status} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
