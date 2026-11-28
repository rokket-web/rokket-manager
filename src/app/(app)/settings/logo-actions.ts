"use server";

import { revalidatePath } from "next/cache";
import { requireActor } from "@/server/authz/session";
import { removeCompanyLogo, setCompanyLogo, type LogoVariant } from "@/server/services/settings";
import { toFormState, type FormState } from "../clients/form-state";

const variantOf = (v: unknown): LogoVariant => (v === "dark" ? "dark" : "light");

export async function uploadLogoAction(variant: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const actor = await requireActor(["ADMIN"]);
  const file = fd.get("logo");
  try {
    if (!(file instanceof File)) return { error: "Choose an image file." };
    await setCompanyLogo(actor, variantOf(variant), Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath("/", "layout");
  return { ok: true, notice: "Logo updated." };
}

export async function removeLogoAction(variant: string): Promise<FormState> {
  const actor = await requireActor(["ADMIN"]);
  try {
    await removeCompanyLogo(actor, variantOf(variant));
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath("/", "layout");
  return { ok: true, notice: "Logo removed." };
}
