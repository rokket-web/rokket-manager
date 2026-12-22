/** Where sign-in may send a client afterwards. Only a portal invoice page, so `next` can't be an open redirect. */
export function portalNext(value: unknown): string | null {
  return typeof value === "string" && /^\/portal\/invoices\/[A-Za-z0-9_-]+$/.test(value) ? value : null;
}
