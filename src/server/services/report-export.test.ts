import { describe, expect, it, vi } from "vitest";

vi.mock("./reports", () => ({ salesReport: vi.fn(), salesTaxReport: vi.fn() }));

const { reportCsv } = await import("./report-export");
const { renderReportPdf } = await import("@/server/pdf/report");

const doc = {
  title: "Sales tax collected",
  period: "Jan 1, 2026 to Jan 31, 2026",
  slug: "x",
  summary: [["Sales tax collected", -62] as [string, number]],
  sections: [
    {
      heading: "Payments",
      columns: ["Paid", "Invoice", "Client", "Tax"],
      empty: "None.",
      rows: Array.from({ length: 80 }, () => [new Date("2026-01-05T00:00:00Z"), "INV-3675", '=HYPERLINK("x") \u{1F680}, Inc', { cents: -123_456 }]),
    },
  ],
};

describe("report downloads", () => {
  it("neutralizes formulas in text but keeps negative amounts as numbers", () => {
    const csv = reportCsv(doc);
    expect(csv).toContain('2026-01-05,INV-3675,"\'=HYPERLINK(""x"")');
    expect(csv).toContain(",-1234.56\r\n");
    expect(csv).toContain("Sales tax collected,-0.62");
  });
  it("renders a multi-page PDF, including characters the fonts cannot draw", async () => {
    const bytes = await renderReportPdf(doc, "Rokket");
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
  });
});
