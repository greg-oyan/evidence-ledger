import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseDocumentBuffer } from "../documentParser";
import { reportToCsv, reportToDocxBytes, reportToPdfBytes, type AuditReport } from "../exporters";
import fixture from "../fixtures/sample-audit.json";
import { ABSENCE_STATEMENT } from "../schemas";

const report = fixture as AuditReport;

describe("report exports", () => {
  it("quotes CSV fields, uses CRLF, and neutralizes spreadsheet formulas", () => {
    const [claim] = report.claims;
    const csv = reportToCsv({
      ...report,
      claims: [{ ...claim, text: '=HYPERLINK("link", "label")\nsecond line', absence: true }],
    });
    expect(csv).toContain("Claim ID,Claim Text,Category,Rubric Score,Status,Citations,Notes/Absence\r\n");
    expect(csv).toContain(`"${claim.id}","'=HYPERLINK(""link"", ""label"")\r\nsecond line"`);
    expect(csv).toContain(`Source: ${claim.sourceSentence.replaceAll('"', '""')}`);
    expect(csv).toContain(ABSENCE_STATEMENT);
    expect(csv.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
  });

  it("creates a valid Word package and preserves claim citations and Unicode", async () => {
    const summary = "Decision: “review” <first> & ☀️";
    const bytes = await reportToDocxBytes({ ...report, fragilitySummary: summary });
    const zip = await JSZip.loadAsync(bytes);
    expect(zip.file("[Content_Types].xml")).not.toBeNull();
    expect(zip.file("_rels/.rels")).not.toBeNull();
    const xml = await zip.file("word/document.xml")?.async("string");
    expect(xml).toContain("&lt;first&gt; &amp;");
    const extracted = await parseDocumentBuffer(bytes, "report.docx");
    expect(extracted.text).toContain("Evidence Ledger — Audit Report");
    expect(extracted.text).toContain(summary);
    for (const claim of report.claims) {
      expect(extracted.text).toContain(`Claim ${claim.id}: ${claim.text}`);
      expect(extracted.text).toContain(`Source: ${claim.sourceSentence}`);
      for (const passage of claim.supportPassages) expect(extracted.text).toContain(passage);
    }
  });

  it("builds a readable, wrapped multi-page PDF without unsupported-font errors", async () => {
    const words = "unbroken".repeat(72);
    const bytes = await reportToPdfBytes({ ...report, fragilitySummary: `“Café”—example… 📃 中文 ${words}` });
    expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe("%PDF-");
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    const extracted = await parseDocumentBuffer(bytes, "report.pdf");
    expect(extracted.text).toContain('"Cafe"-example...');
    expect(extracted.text.replace(/\s/g, "")).toContain(words);
    expect(extracted.text).toContain(`Page ${pdf.getPageCount()} of ${pdf.getPageCount()}`);
  });

  it("exports a report with no claims in every format", async () => {
    const empty = { ...report, claims: [] };
    expect(reportToCsv(empty).trim().split("\r\n")).toHaveLength(1);
    const docx = await parseDocumentBuffer(await reportToDocxBytes(empty), "empty.docx");
    expect(docx.text).not.toContain("Claim ");
    const pdf = await PDFDocument.load(await reportToPdfBytes(empty));
    expect(pdf.getPageCount()).toBe(1);
  });
});
