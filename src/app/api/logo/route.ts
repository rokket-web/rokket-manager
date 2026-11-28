import { getActor } from "@/server/authz/session";
import { readCompanyLogo } from "@/server/services/settings";

export const dynamic = "force-dynamic";

// Any signed-in user sees the logo in the sidebar. The URL carries ?v=<version>, so it can cache hard.
export async function GET() {
  const actor = await getActor();
  if (!actor) return new Response("Unauthorized", { status: 401 });
  const logo = await readCompanyLogo();
  if (!logo) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(logo.bytes), {
    headers: {
      "Content-Type": logo.contentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
