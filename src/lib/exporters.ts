import { formatRubricScore, type AuditReport } from "./reportData";
import { ABSENCE_STATEMENT, type LedgerClaim } from "./schemas";

export type { AuditReport } from "./reportData";

function citations(claim: LedgerClaim): string[] {
  return [
    claim.sourceSentence && `Source: ${claim.sourceSentence}`,
    ...claim.supportPassages.map((text) => `Support: ${text}`),
    ...(claim.contradiction ? [`Contradiction A: ${claim.contradiction.passageA}`, `Contradiction B: ${claim.contradiction.passageB}`] : []),
  ].filter(Boolean);
}

function notes(claim: LedgerClaim): string[] {
  return [
    claim.absence ? ABSENCE_STATEMENT : "",
    claim.rubric.decisionImpactReason,
    claim.rubric.justification,
    claim.contradiction?.explanation,
    claim.reviewerQuestion ? `Ask the author: ${claim.reviewerQuestion}` : "",
  ].filter((value): value is string => Boolean(value));
}

function csvField(value: string): string {
  const safe = /^[\s\u0000]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return `"${safe.replace(/\r\n|\r|\n/g, "\r\n").replaceAll('"', '""')}"`;
}

export function reportToCsv(report: AuditReport): string {
  return [
    "Claim ID,Claim Text,Category,Rubric Score,Status,Citations,Notes/Absence",
    ...report.claims.map((claim) => [
      claim.id, claim.text, claim.type, formatRubricScore(claim.rubric), claim.status,
      citations(claim).join("\n"), notes(claim).join("\n"),
    ].map(csvField).join(",")),
  ].join("\r\n") + "\r\n";
}

type ReportLine = { text: string; kind: "title" | "heading" | "body" };

function reportLines(report: AuditReport): ReportLine[] {
  const lines: ReportLine[] = [
    { text: "Evidence Ledger — Audit Report", kind: "title" },
    { text: `Rubric v${report.rubricVersion}`, kind: "body" },
    { text: "Decision risk summary", kind: "heading" },
    { text: report.fragilitySummary, kind: "body" },
  ];
  for (const claim of report.claims) {
    lines.push({ text: `Claim ${claim.id}: ${claim.text}`, kind: "heading" });
    for (const text of [
      `${claim.type} · ${claim.status}`, formatRubricScore(claim.rubric), ...citations(claim), ...notes(claim),
    ]) lines.push({ text, kind: "body" });
  }
  return lines;
}

function xmlText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export async function reportToDocxBytes(report: AuditReport): Promise<Uint8Array> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  const paragraphs = reportLines(report).map(({ text, kind }) => {
    const style = kind === "body" ? "" : `<w:rPr><w:b/><w:sz w:val="${kind === "title" ? "36" : "26"}"/></w:rPr>`;
    const runs = text.split(/\r\n|\r|\n/).map((line) => `<w:t xml:space="preserve">${xmlText(line)}</w:t>`).join("<w:br/>");
    return `<w:p><w:r>${style}${runs}</w:r></w:p>`;
  }).join("");
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

function ascii(text: string): string {
  return text.replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-").replace(/…/g, "...").replace(/·/g, " | ")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^ -~\r\n\t]/gu, (char) => /\s/.test(char) ? " " : "?");
}

function wrapText(text: string, fits: (line: string) => boolean): string[] {
  const lines: string[] = [];
  for (const paragraph of ascii(text).split(/\r\n|\r|\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (fits(candidate)) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const char of word) {
        if (line && !fits(line + char)) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

export async function reportToPdfBytes(report: AuditReport): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle("Evidence Ledger - Audit Report");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = 612;
  const height = 792;
  const margin = 54;
  const textColor = rgb(0.12, 0.16, 0.21);
  let page = pdf.addPage([width, height]);
  let y = height - margin;
  for (const { text, kind } of reportLines(report)) {
    const font = kind === "body" ? regular : bold;
    const size = kind === "title" ? 20 : kind === "heading" ? 12 : 10;
    const leading = size + 4;
    const lines = wrapText(text, (line) => font.widthOfTextAtSize(line, size) <= width - 2 * margin);
    if (kind !== "body" && y < margin + leading * 2) {
      page = pdf.addPage([width, height]);
      y = height - margin;
    }
    for (const line of lines) {
      if (y < margin) {
        page = pdf.addPage([width, height]);
        y = height - margin;
      }
      if (line) page.drawText(line, { x: margin, y, size, font, color: textColor });
      y -= leading;
    }
    y -= kind === "body" ? 4 : 8;
  }
  for (const [index, printed] of pdf.getPages().entries()) {
    printed.drawText(`Page ${index + 1} of ${pdf.getPageCount()}`, {
      x: margin, y: margin / 2, size: 9, font: regular, color: textColor,
    });
  }
  return pdf.save();
}
