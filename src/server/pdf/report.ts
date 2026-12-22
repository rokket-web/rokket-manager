import { PDFDocument, StandardFonts, rgb, type PDFPage } from "pdf-lib";
import { fmtDateUtc } from "@/lib/format";
import { formatCents } from "@/lib/money";
import type { Cell, ReportDoc, ReportSection } from "@/server/services/report-export";
import { pdfSafe, wrap } from "./render";

// A4 landscape: the tables have up to eight columns.
const W = 841.89;
const H = 595.28;
const M = 40;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.42, 0.42, 0.46);
const RULE = rgb(0.82, 0.82, 0.85);
const SIZE = 9;
const GAP = 8;

const show = (c: Cell) => (c === null ? "-" : typeof c === "string" ? c : c instanceof Date ? fmtDateUtc(c) : formatCents(c.cents));

export async function renderReportPdf(doc: ReportDoc, company: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M;

  const text = (s: string, x: number, size = SIZE, f = font, color = INK) => page.drawText(pdfSafe(s), { x, y, size, font: f, color });
  const rule = () => page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: RULE });
  const ensure = (h: number, after?: () => void) => {
    if (y - h >= M + 16) return;
    page = pdf.addPage([W, H]);
    y = H - M;
    after?.();
  };

  text(company, M, 10, font, MUTED);
  y -= 20;
  text(doc.title, M, 18, bold);
  y -= 16;
  text(doc.period, M, 10);
  y -= 26;
  for (const [label, cents] of doc.summary) {
    text(label, M, 10);
    const amount = formatCents(cents);
    text(amount, M + 260 - bold.widthOfTextAtSize(amount, 10), 10, bold);
    y -= 15;
  }

  const table = (s: ReportSection) => {
    // Money columns are fixed width and right-aligned; the client column takes whatever the others leave.
    const numeric = s.columns.map((_, i) => s.rows.some((r) => typeof r[i] === "object" && r[i] !== null && "cents" in (r[i] as object)));
    const fixed: number[] = s.columns.map((c, i) => (c === "Client" ? 0 : numeric[i] ? 78 : 72));
    const rest = W - 2 * M - fixed.reduce((a, b) => a + b, 0);
    const widths = fixed.map((w) => w || rest);
    const line = (cells: string[], f = font, color = INK) => {
      let x = M;
      cells.forEach((cell, i) => {
        const t = pdfSafe(cell);
        text(t, numeric[i] ? x + widths[i] - f.widthOfTextAtSize(t, SIZE) : x, SIZE, f, color);
        x += widths[i];
      });
    };
    const header = () => {
      line(s.columns, bold, MUTED);
      y -= 6;
      rule();
      y -= 13;
    };

    y -= 16;
    ensure(70);
    text(s.heading, M, 12, bold);
    y -= 14;
    if (s.note) {
      text(s.note, M, 8, font, MUTED);
      y -= 16;
    }
    if (s.rows.length === 0) {
      text(s.empty, M, SIZE, font, MUTED);
      y -= 13;
      return;
    }
    header();
    for (const row of s.rows) {
      const cells = row.map((c, i) => wrap(show(c), font, SIZE, widths[i] - GAP));
      const height = Math.max(...cells.map((c) => c.length));
      ensure(height * 12, header);
      for (let n = 0; n < height; n++) {
        line(cells.map((c) => c[n] ?? ""));
        y -= 12;
      }
      y -= 3;
    }
  };
  doc.sections.forEach(table);

  const pages = pdf.getPages();
  pages.forEach((p, i) =>
    p.drawText(`Page ${i + 1} of ${pages.length}`, { x: W - M - 60, y: M - 14, size: 8, font, color: MUTED }),
  );
  pdf.setTitle(pdfSafe(`${doc.title}, ${doc.period}`));
  pdf.setProducer("Rokket Manager");
  return pdf.save();
}
