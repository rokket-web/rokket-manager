import { formatCents } from "@/lib/money";
import { publicRecurring, reconcileRecurring } from "@/server/services/recurring";

export const metadata = { title: "Monthly payment", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function SubscribeDonePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const { token } = await params;
  const { result } = await searchParams;
  const found = await publicRecurring(token);
  if (found) await reconcileRecurring(found.id);
  const s = found && (await publicRecurring(token));
  const amount = s ? formatCents(s.totalCents, s.currency) : "";
  const [title, body] = !s
    ? ["Not found", "This link is not valid."]
    : result === "success"
      ? ["You're all set", `Monthly payment of ${amount} is set up. Stripe charges it on the schedule shown at checkout; bank payments can take a few days.`]
      : ["Signup not completed", "No payment details were saved and you have not been charged."];
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-3 p-6">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-muted-foreground text-sm">{body}</p>
      {s?.status === "PENDING" && result !== "success" && (
        <a href={`/subscribe/${token}`} className="text-sm underline">
          Try again
        </a>
      )}
    </main>
  );
}
