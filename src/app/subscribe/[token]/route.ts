import { NextResponse } from "next/server";
import { ConflictError, NotFoundError } from "@/server/errors";
import { StripeNotConfiguredError } from "@/server/stripe";
import { startSignup } from "@/server/services/recurring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public signup link for monthly billing: the unguessable token authorises signing up for THIS record only. */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  try {
    const { url } = await startSignup(token);
    return NextResponse.redirect(url, { status: 303, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof NotFoundError) return new NextResponse("Not found", { status: 404 });
    if (e instanceof ConflictError) return new NextResponse(e.message, { status: 409 });
    if (e instanceof StripeNotConfiguredError) return new NextResponse("Online payments are unavailable.", { status: 503 });
    console.error("[subscribe]", e instanceof Error ? e.name : e);
    return new NextResponse("Something went wrong. Please try again.", { status: 500 });
  }
}
