"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { removeLogoAction, uploadLogoAction } from "./logo-actions";
import type { FormState } from "../clients/form-state";

type Variant = "light" | "dark";

function LogoSlot({ variant, src, companyName }: { variant: Variant; src: string | null; companyName: string }) {
  const [up, upAction, upPending] = useActionState<FormState, FormData>(uploadLogoAction.bind(null, variant), {});
  const [rm, rmAction, rmPending] = useActionState<FormState, FormData>(removeLogoAction.bind(null, variant), {});
  const msg = up.error ?? rm.error ?? up.notice ?? rm.notice;
  const isError = Boolean(up.error ?? rm.error);
  const dark = variant === "dark";
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium">{dark ? "Dark theme" : "Light theme"}</h3>
      <div
        className={`flex h-16 w-48 items-center rounded-md border px-3 ${dark ? "border-neutral-700 bg-neutral-900 text-white" : "border-neutral-200 bg-white text-black"}`}
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={`${companyName} ${variant} logo`} className="max-h-10 w-auto max-w-full object-contain" />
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
          aria-label={`${dark ? "Dark" : "Light"} theme logo file`}
          className="text-sm"
        />
        <Button type="submit" size="sm" disabled={upPending}>
          {upPending ? "Uploading…" : src ? "Replace" : "Upload"}
        </Button>
      </form>
      {src && (
        <form action={rmAction}>
          <Button type="submit" size="sm" variant="outline" disabled={rmPending}>
            Remove
          </Button>
        </form>
      )}
      {msg && (
        <p role="status" className={isError ? "text-destructive text-sm" : "text-sm text-green-600"}>
          {msg}
        </p>
      )}
    </div>
  );
}

export function LogoForm({
  lightSrc,
  darkSrc,
  companyName,
}: {
  lightSrc: string | null;
  darkSrc: string | null;
  companyName: string;
}) {
  return (
    <div className="space-y-4">
      <div className="grid gap-6 sm:grid-cols-2">
        <LogoSlot variant="light" src={lightSrc} companyName={companyName} />
        <LogoSlot variant="dark" src={darkSrc} companyName={companyName} />
      </div>
      <p className="text-muted-foreground text-xs">
        PNG, JPEG or WebP, up to 512 KB each. If you only upload one, it is used for both themes.
      </p>
    </div>
  );
}
