"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { removeLogoAction, uploadLogoAction } from "./logo-actions";
import type { FormState } from "../clients/form-state";

export function LogoForm({ logoSrc, companyName }: { logoSrc: string | null; companyName: string }) {
  const [up, upAction, upPending] = useActionState<FormState, FormData>(uploadLogoAction, {});
  const [rm, rmAction, rmPending] = useActionState<FormState, FormData>(removeLogoAction, {});
  const msg = up.error ?? rm.error ?? up.notice ?? rm.notice;
  const isError = Boolean(up.error ?? rm.error);
  return (
    <div className="space-y-3">
      <div className="bg-sidebar flex h-16 w-48 items-center rounded-md border px-3">
        {logoSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoSrc} alt={`${companyName} logo`} className="max-h-10 w-auto max-w-full object-contain" />
        ) : (
          <span className="text-xl font-semibold tracking-tight">{companyName}</span>
        )}
      </div>
      <form action={upAction} className="flex flex-wrap items-center gap-2">
        <input
          type="file"
          name="logo"
          accept="image/png,image/jpeg,image/webp"
          required
          aria-label="Logo file"
          className="text-sm"
        />
        <Button type="submit" size="sm" disabled={upPending}>
          {upPending ? "Uploading…" : logoSrc ? "Replace logo" : "Upload logo"}
        </Button>
      </form>
      {logoSrc && (
        <form action={rmAction}>
          <Button type="submit" size="sm" variant="outline" disabled={rmPending}>
            Remove logo
          </Button>
        </form>
      )}
      <p className="text-muted-foreground text-xs">PNG, JPEG or WebP, up to 512 KB. A wide logo on a transparent background works best.</p>
      {msg && (
        <p role="status" className={isError ? "text-destructive text-sm" : "text-sm text-green-600"}>
          {msg}
        </p>
      )}
    </div>
  );
}
