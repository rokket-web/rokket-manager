import { describe, expect, it } from "vitest";
import { portalNext } from "./portal-next";

describe("portalNext", () => {
  it("allows a portal invoice page", () => {
    expect(portalNext("/portal/invoices/abc_123-X")).toBe("/portal/invoices/abc_123-X");
  });
  it("refuses everything else", () => {
    for (const v of [
      undefined,
      ["/portal/invoices/a"],
      "",
      "/",
      "/settings",
      "https://evil.test/portal/invoices/a",
      "//evil.test/portal/invoices/a",
      "/portal/invoices/a/../../settings",
      "/portal/invoices/a?x=1",
      "/portal/invoices/a\n",
    ])
      expect(portalNext(v)).toBeNull();
  });
});
