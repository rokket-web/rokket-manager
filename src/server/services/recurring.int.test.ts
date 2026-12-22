import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { db } from "@/server/db";
import { ConflictError, ForbiddenError } from "@/server/errors";
import type { ActorLike } from "@/server/authz/clients";
import { setMailerForTests, type MailMessage } from "@/server/mail";
import { setStripeForTests } from "@/server/stripe";
import * as recurring from "./recurring";
import { processStripeEvent } from "./stripe-payments";

const P = `ZZTEST-${Math.random().toString(36).slice(2, 8)}`;
let admin: ActorLike;
let clientId: string;

const stripe = new Stripe("sk_test_dummy");
const create = vi.fn();
const retrieve = vi.fn();
const expire = vi.fn();
const cancel = vi.fn();
const payments = vi.fn();
const sent: MailMessage[] = [];
let seq = 0;

const ev = (type: string, object: object) => ({ id: `evt_${P}_${++seq}`, object: "event", type, data: { object } }) as unknown as Stripe.Event;
const paid = (subscriptionId: string, stripeSub: string, invoiceId: string, amount: number) =>
  ev("invoice.paid", {
    id: invoiceId,
    amount_paid: amount,
    created: 1_700_000_000,
    customer: `cus_${P}`,
    status_transitions: { paid_at: 1_700_000_000 },
    parent: { subscription_details: { subscription: stripeSub, metadata: { subscriptionId } } },
  });

async function sentRecurring() {
  const d = await recurring.createRecurring(admin, {
    clientId,
    lines: [{ description: "Hosting", quantity: "1", unitPrice: "100", taxable: false }],
  });
  await recurring.sendRecurring(admin, d.id);
  return db.subscription.findUniqueOrThrow({ where: { id: d.id } });
}

beforeAll(async () => {
  const a = await db.user.findUniqueOrThrow({ where: { email: "admin@rokket.test" } });
  admin = { id: a.id, role: "ADMIN" };
  clientId = (await db.client.create({ data: { name: `${P} Client`, billingEmail: "ap@example.test" } })).id;
  Object.assign(stripe.checkout.sessions, { create, retrieve, expire });
  Object.assign(stripe.subscriptions, { cancel });
  Object.assign(stripe.invoicePayments, { list: payments });
  setStripeForTests(stripe);
  setMailerForTests({ send: async (m: MailMessage) => void sent.push(m) });
});

beforeEach(() => {
  for (const f of [create, retrieve, expire, cancel, payments]) f.mockReset();
  create.mockImplementation(async () => ({ id: `cs_${P}_${++seq}`, url: "https://checkout.stripe.test/s", status: "open" }));
  payments.mockImplementation(async ({ invoice }) => ({ data: [{ payment: { payment_intent: `pi_${invoice}` } }] }));
});

afterAll(async () => {
  setStripeForTests(undefined);
  setMailerForTests(undefined);
  await db.payment.deleteMany({ where: { invoice: { clientId } } });
  await db.invoice.deleteMany({ where: { clientId } });
  await db.subscription.deleteMany({ where: { clientId } });
  await db.stripeEvent.deleteMany({ where: { id: { startsWith: `evt_${P}` } } });
  await db.activity.deleteMany({ where: { clientId } });
  await db.client.deleteMany({ where: { id: clientId } });
  await db.$disconnect();
});

describe("recurring billing", () => {
  it("is admin only", async () => {
    await expect(recurring.createRecurring({ id: admin.id, role: "STAFF" }, {})).rejects.toThrow(ForbiddenError);
  });

  it("emails a signup link and opens a monthly checkout for the stored total", async () => {
    const s = await sentRecurring();
    expect(s.status).toBe("PENDING");
    expect(sent.at(-1)!.text).toContain(`/subscribe/${s.publicToken}`);
    await recurring.startSignup(s.publicToken);
    const [args] = create.mock.calls[0];
    expect(args.mode).toBe("subscription");
    expect(args.line_items[0].price_data.unit_amount).toBe(10000);
  });

  it("records each charge once as a numbered, paid invoice", async () => {
    const s = await sentRecurring();
    const first = paid(s.id, `sub_${s.id}`, `in_${P}_1`, 10000);
    expect(await processStripeEvent(first)).toBe("processed");
    expect(await processStripeEvent(first)).toBe("duplicate");
    await processStripeEvent(paid(s.id, `sub_${s.id}`, `in_${P}_1`, 10000)); // same charge, new event id
    await processStripeEvent(paid(s.id, `sub_${s.id}`, `in_${P}_2`, 10000));
    const invs = await db.invoice.findMany({ where: { subscriptionId: s.id }, include: { payments: true, lines: true } });
    expect(invs).toHaveLength(2);
    for (const i of invs) {
      expect(i.status).toBe("PAID");
      expect(i.number).toMatch(/^INV-\d{4,}$/);
      expect(i.lines).toHaveLength(1);
      expect(i.payments[0].stripePaymentIntentId).toMatch(/^pi_in_/);
    }
    expect((await db.subscription.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("ACTIVE");
  });

  it("cancels at Stripe, and keeps it unchanged if Stripe refuses", async () => {
    const s = await sentRecurring();
    await processStripeEvent(paid(s.id, `sub_${s.id}`, `in_${P}_3`, 10000));
    cancel.mockRejectedValueOnce(new Error("down"));
    Object.assign(stripe.subscriptions, { retrieve: vi.fn(async () => ({ status: "active" })) });
    await expect(recurring.cancelRecurring(admin, s.id)).rejects.toThrow(ConflictError);
    expect((await db.subscription.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("ACTIVE");
    cancel.mockResolvedValue({});
    await recurring.cancelRecurring(admin, s.id);
    expect((await db.subscription.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("CANCELED");
  });
});
