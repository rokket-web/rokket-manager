import { NextResponse } from "next/server";
import { resolveRange } from "@/lib/reports";
import { getActor } from "@/server/authz/session";
import { ForbiddenError } from "@/server/errors";
import { renderReportPdf } from "@/server/pdf/report";
import { buildReportDoc, reportCsv } from "@/server/services/report-export";
import { readCompanyProfile } from "@/server/services/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const actor = await getActor();
  if (!actor) return new NextResponse("Unauthorized", { status: 401 });
  const q = new URL(req.url).searchParams;
  const range = resolveRange({ range: q.get("range") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined });
  // A file must never silently cover different dates from the ones asked for.
  if (range.error) return new NextResponse("Invalid dates", { status: 400 });
  const format = q.get("format") === "pdf" ? "pdf" : "csv";
  try {
    const doc = await buildReportDoc(actor, q.get("report") === "tax" ? "tax" : "sales", range);
    const body = format === "pdf" ? Buffer.from(await renderReportPdf(doc, (await readCompanyProfile()).name)) : reportCsv(doc);
    return new NextResponse(body, {
      headers: {
        "Content-Type": format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${doc.slug}.${format}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof ForbiddenError) return new NextResponse("Forbidden", { status: 403 });
    throw e;
  }
}
