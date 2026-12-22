import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveRange } from "@/lib/reports";
import { db } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import type { ActorLike } from "@/server/authz/clients";
import { salesReport, salesTaxReport } from "./reports";

const P = `ZZTEST-${Math.random().toString(36).slice(2, 8)}`;
let admin: ActorLike;
let clientId: string;

const day = (s: string) => new Date(`${s}T00:00:00Z`);
// A period no real data falls in.
const march = resolveRange({ range: "custom", from: "2001-03-01", to: "2001-03-31" });

async function invoice(n: number, status: "SENT" | "PARTIALLY_PAID" | "PAID" | "VOID" | "DRAFT", payments: [string, number][] = []) {
  return db.invoice.create({
    data: {
      clientId,
      number: status === "DRAFT" ? null : `${P}-${n}`,
      status,
      issueDate: day("2001-03-10"),
      dueDate: day("2001-04-10"),
      taxRateBps: 1000,
      subtotalCents: 10_000,
      taxCents: 1_000,
      totalCents: 11_000,
      paidCents: payments.reduce((s, [, a]) => s + a, 0),
      lines: { create: { position: 0, description: "Work", quantityMilli: 1000, unitPriceCents: 10_000, taxable: true, amountCents: 10_000 } },
      payments: {
        create: payments.map(([date, amountCents]) => ({ method: "MANUAL" as const, status: "SUCCEEDED" as const, amountCents, paidAt: day(date) })),
      },
    },
  });
}

beforeAll(async () => {
  const a = await db.user.findUniqueOrThrow({ where: { email: "admin@rokket.test" } });
  admin = { id: a.id, role: "ADMIN" };
  clientId = (await db.client.create({ data: { name: `${P} Client` } })).id;
  await invoice(1, "PAID", [["2001-03-31", 11_000]]);
  await invoice(2, "PARTIALLY_PAID", [["2001-02-28", 5_500], ["2001-03-01", 2_200]]);
  await invoice(3, "VOID");
  await invoice(4, "DRAFT");
});

afterAll(async () => {
  await db.payment.deleteMany({ where: { invoice: { clientId } } });
  await db.invoice.deleteMany({ where: { clientId } });
  await db.client.deleteMany({ where: { id: clientId } });
  await db.$disconnect();
});

describe("reports", () => {
  it("are admin only", async () => {
    for (const role of ["STAFF", "CLIENT"] as const) {
      await expect(salesTaxReport({ id: admin.id, role }, march)).rejects.toThrow(ForbiddenError);
      await expect(salesReport({ id: admin.id, role }, march)).rejects.toThrow(ForbiddenError);
    }
  });
  it("counts tax on payments received inside the period only", async () => {
    const { rows, totals } = await salesTaxReport(admin, march);
    expect(rows.map((r) => r.number)).toEqual([`${P}-2`, `${P}-1`]);
    expect(totals).toEqual({ collectedCents: 13_200, taxCents: 1_200, taxableCents: 12_000, nonTaxableCents: 0 });
  });
  it("separates sales, outstanding and voided, and leaves drafts out", async () => {
    const r = await salesReport(admin, march);
    expect(r.sales.map((i) => i.number)).toEqual([`${P}-1`, `${P}-2`]);
    expect(r.voided.map((i) => i.number)).toEqual([`${P}-3`]);
    // Outstanding ignores the period, so it may include other rows in the database.
    expect(r.outstanding.filter((i) => i.client.id === clientId).map((i) => [i.number, i.balanceCents])).toEqual([[`${P}-2`, 3_300]]);
    expect(r.totals).toMatchObject({ salesCents: 22_000, salesTaxCents: 2_000, collectedCents: 13_200, voidedCents: 11_000 });
  });
});
