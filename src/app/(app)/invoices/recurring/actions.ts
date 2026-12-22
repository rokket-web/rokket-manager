"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActor } from "@/server/authz/session";
import { ConflictError } from "@/server/errors";
import { cancelRecurring, createRecurring, deleteDraftRecurring, sendRecurring } from "@/server/services/recurring";
import { docValues, formToDoc } from "../../billing-form";
import { toFormState, type FormState } from "../../clients/form-state";

export async function createRecurringAction(_p: FormState, fd: FormData): Promise<FormState> {
  const actor = await requireActor(["ADMIN"]);
  const doc = formToDoc(fd);
  let id: string;
  try {
    id = (await createRecurring(actor, doc)).id;
  } catch (e) {
    if (e instanceof ConflictError) return { error: e.message, values: docValues(doc) };
    return toFormState(e, docValues(doc));
  }
  revalidatePath("/invoices/recurring");
  redirect(`/invoices/recurring/${id}`);
}

async function guarded(id: string, fn: () => Promise<string>) {
  const p = new URLSearchParams();
  try {
    p.set("notice", await fn());
  } catch (e) {
    if (!(e instanceof ConflictError)) throw e;
    p.set("error", e.message);
  }
  revalidatePath("/invoices/recurring");
  redirect(`/invoices/recurring/${id}?${p}`);
}

export async function sendRecurringAction(id: string) {
  const actor = await requireActor(["ADMIN"]);
  await guarded(id, async () => `Emailed to ${(await sendRecurring(actor, id)).to}.`);
}

export async function cancelRecurringAction(id: string) {
  const actor = await requireActor(["ADMIN"]);
  await guarded(id, async () => {
    await cancelRecurring(actor, id);
    return "Canceled. The client will not be charged again.";
  });
}

export async function deleteRecurringAction(id: string) {
  const actor = await requireActor(["ADMIN"]);
  try {
    await deleteDraftRecurring(actor, id);
  } catch (e) {
    if (!(e instanceof ConflictError)) throw e;
    redirect(`/invoices/recurring/${id}?${new URLSearchParams({ error: e.message })}`);
  }
  revalidatePath("/invoices/recurring");
  redirect("/invoices/recurring");
}
