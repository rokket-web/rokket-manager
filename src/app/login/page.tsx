import { redirect } from "next/navigation";
import { portalNext } from "@/lib/portal-next";
import { getActor } from "@/server/authz/session";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ mode?: string; next?: string }> }) {
  const sp = await searchParams;
  const next = portalNext(sp.next);
  // Already signed in: go straight to the invoice the button pointed at.
  if (next && (await getActor())?.role === "CLIENT") redirect(next);
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <LoginForm initialMode={sp.mode === "link" ? "link" : "password"} next={next ?? "/"} />
    </main>
  );
}
