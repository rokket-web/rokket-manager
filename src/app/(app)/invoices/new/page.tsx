import Link from "next/link";
import { DocForm } from "@/components/billing/doc-form";
import { buttonVariants } from "@/components/ui/button";
import { requireActor } from "@/server/authz/session";
import { listBillingOptions } from "@/server/services/billing-options";
import { createInvoiceAction } from "../actions";
import { createRecurringAction } from "../recurring/actions";

export const metadata = { title: "New invoice" };
export const dynamic = "force-dynamic";

export default async function NewInvoicePage({ searchParams }: { searchParams: Promise<{ clientId?: string; type?: string }> }) {
  const actor = await requireActor(["ADMIN"]);
  const { clientId, type } = await searchParams;
  const recurring = type === "recurring";
  const { clients, projects } = await listBillingOptions(actor);
  const tab = (label: string, isRecurring: boolean) => {
    const p = new URLSearchParams();
    if (clientId) p.set("clientId", clientId);
    if (isRecurring) p.set("type", "recurring");
    return (
      <Link
        href={`/invoices/new${p.size ? `?${p}` : ""}`}
        aria-current={recurring === isRecurring ? "page" : undefined}
        className={buttonVariants({ variant: recurring === isRecurring ? "default" : "outline", size: "sm" })}
      >
        {label}
      </Link>
    );
  };
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">New invoice</h1>
      <nav aria-label="Invoice type" className="flex gap-2">
        {tab("One-time", false)}
        {tab("Monthly recurring", true)}
      </nav>
      {recurring && (
        <p className="text-muted-foreground max-w-2xl text-sm">
          The client enters their payment details once on Stripe and is charged monthly from the billing date until you cancel. If they
          sign up after that date, they pay the first month at signup. Each charge creates a paid invoice.
        </p>
      )}
      <DocForm
        key={recurring ? "recurring" : "invoice"}
        kind={recurring ? "recurring" : "invoice"}
        clients={clients}
        projects={projects}
        action={recurring ? createRecurringAction : createInvoiceAction}
        defaults={{ clientId: clientId ?? "", billingDate: recurring ? new Date().toISOString().slice(0, 10) : "" }}
        submitLabel="Save draft"
        cancelHref="/invoices"
      />
    </div>
  );
}
