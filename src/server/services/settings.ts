import { db, withRetry } from "@/server/db";
import { audit } from "@/server/audit";
import type { ActorLike } from "@/server/authz/clients";
import { assertBilling } from "@/server/authz/billing";
import { ValidationError } from "@/server/errors";
import { billingSettingsSchema, type CompanyProfile } from "@/lib/validation/settings";
import type { Prisma } from "@/generated/prisma/client";

const FALLBACK: CompanyProfile = { name: "Rokket", address: null, email: null, phone: null, paymentInstructions: null };

type Reader = Pick<typeof db, "setting">;

/** Company details printed on quotes/invoices. Falls back to a bare name until the admin saves settings. */
export async function readCompanyProfile(reader: Reader = db): Promise<CompanyProfile> {
  const row = await reader.setting.findUnique({ where: { key: "companyProfile" } });
  const v = row?.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return FALLBACK;
  const o = v as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" && o[k] ? (o[k] as string) : null);
  return {
    name: s("name") ?? FALLBACK.name,
    address: s("address"),
    email: s("email"),
    phone: s("phone"),
    paymentInstructions: s("paymentInstructions"),
  };
}

export async function getBillingSettings(actor: ActorLike) {
  assertBilling(actor, "billing:read");
  return withRetry(async () => {
    const [company, tax] = await Promise.all([
      readCompanyProfile(),
      db.setting.findUnique({ where: { key: "defaultTaxRateBps" } }),
    ]);
    return { company, defaultTaxRateBps: typeof tax?.value === "number" ? tax.value : 0 };
  });
}

export async function updateBillingSettings(actor: ActorLike, raw: unknown) {
  assertBilling(actor, "billing:write");
  const input = billingSettingsSchema.parse(raw);
  const profile: Prisma.InputJsonValue = {
    name: input.companyName,
    address: input.companyAddress,
    email: input.companyEmail,
    phone: input.companyPhone,
    paymentInstructions: input.paymentInstructions,
  };
  await db.$transaction(async (tx) => {
    await tx.setting.upsert({ where: { key: "companyProfile" }, update: { value: profile }, create: { key: "companyProfile", value: profile } });
    await tx.setting.upsert({
      where: { key: "defaultTaxRateBps" },
      update: { value: input.defaultTaxRate },
      create: { key: "defaultTaxRateBps", value: input.defaultTaxRate },
    });
    await audit(
      { actorId: actor.id, action: "settings.billing.update", entity: "Setting", meta: { defaultTaxRateBps: input.defaultTaxRate } },
      tx,
    );
  });
}

// ---- Company logo (shown in the app sidebar) ----
// Stored in the Setting table as base64 (small, capped) so it needs no migration or storage setup.
// SVG is rejected on purpose: it can carry script. The type is decided from the file's magic bytes, not the client's claim.
export const LOGO_MAX_BYTES = 512 * 1024;

function sniffImage(b: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

export type LogoVariant = "light" | "dark";
export const LOGO_VARIANTS: LogoVariant[] = ["light", "dark"];
// "light" keeps the original key so a logo uploaded before the dark variant existed still works.
const logoKey = (v: LogoVariant) => (v === "dark" ? "companyLogoDark" : "companyLogo");

export async function setCompanyLogo(actor: ActorLike, variant: LogoVariant, bytes: Buffer) {
  assertBilling(actor, "billing:write");
  if (bytes.length === 0) throw new ValidationError("Choose an image file.");
  if (bytes.length > LOGO_MAX_BYTES) throw new ValidationError("The logo must be 512 KB or smaller.");
  const contentType = sniffImage(bytes);
  if (!contentType) throw new ValidationError("The logo must be a PNG, JPEG or WebP image.");
  const value: Prisma.InputJsonValue = { contentType, data: bytes.toString("base64") };
  const key = logoKey(variant);
  await db.$transaction(async (tx) => {
    await tx.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
    await audit({ actorId: actor.id, action: "settings.logo.set", entity: "Setting", meta: { variant, contentType, bytes: bytes.length } }, tx);
  });
}

export async function removeCompanyLogo(actor: ActorLike, variant: LogoVariant) {
  assertBilling(actor, "billing:write");
  await db.$transaction(async (tx) => {
    await tx.setting.deleteMany({ where: { key: logoKey(variant) } });
    await audit({ actorId: actor.id, action: "settings.logo.remove", entity: "Setting", meta: { variant } }, tx);
  });
}

/** Cheap check for the shell: never loads the images. Cache-busting versions, or null when that variant is not set. */
export async function getLogoVersions(): Promise<Record<LogoVariant, number | null>> {
  const rows = await db.setting.findMany({
    where: { key: { in: LOGO_VARIANTS.map(logoKey) } },
    select: { key: true, updatedAt: true },
  });
  const ver = (v: LogoVariant) => rows.find((r) => r.key === logoKey(v))?.updatedAt.getTime() ?? null;
  return { light: ver("light"), dark: ver("dark") };
}

/** What the sidebar should show in each theme: a missing variant falls back to the other one. */
export async function getSidebarLogos(): Promise<{ light: { variant: LogoVariant; v: number } | null; dark: { variant: LogoVariant; v: number } | null }> {
  const { light, dark } = await getLogoVersions();
  const pick = (a: LogoVariant, av: number | null, b: LogoVariant, bv: number | null) =>
    av ? { variant: a, v: av } : bv ? { variant: b, v: bv } : null;
  return { light: pick("light", light, "dark", dark), dark: pick("dark", dark, "light", light) };
}

export async function readCompanyLogo(variant: LogoVariant): Promise<{ contentType: string; bytes: Buffer; version: number } | null> {
  const row = await db.setting.findUnique({ where: { key: logoKey(variant) } });
  const v = row?.value;
  if (!row || !v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.contentType !== "string" || typeof o.data !== "string") return null;
  return { contentType: o.contentType, bytes: Buffer.from(o.data, "base64"), version: row.updatedAt.getTime() };
}
