import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { MAX_DOCUMENT_CHARS } from "../config";
import { buildPlainTextSegments, findCitationInSegments, parseDocumentBuffer } from "../documentParser";

async function officeFile(files: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, xml] of Object.entries(files)) zip.file(path, xml);
  return zip.generateAsync({ type: "uint8array" });
}

function pdfFile(): Uint8Array {
  const page = (contents: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 5 0 R >> >> /Contents ${contents} 0 R >>`;
  const stream = (label: string) => {
    const text = `BT /F1 12 Tf 30 80 Td (${label}) Tj ET`;
    return `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page(6), page(7),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("First PDF page."), stream("Second PDF page."),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

describe("parseDocumentBuffer", () => {
  it("extracts each PDF page with offsets into the joined text", async () => {
    const parsed = await parseDocumentBuffer(pdfFile(), "memo.PDF");
    expect(parsed).toMatchObject({ fileName: "memo.PDF", format: "pdf", text: "First PDF page.\n\nSecond PDF page.", warnings: [] });
    expect(parsed.segments.map(({ kind, label }) => [kind, label])).toEqual([["page", "Page 1"], ["page", "Page 2"]]);
    expect(findCitationInSegments("Second PDF", parsed.segments)).toMatchObject({ segment: { label: "Page 2" }, matchStart: 0, matchEnd: 10 });
    for (const s of parsed.segments) expect(parsed.text.slice(s.startOffset, s.endOffset)).toBe(s.text);
  });

  const word = (body: string) => officeFile({
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  });

  it("extracts Word paragraphs and table text in order, preserving spaces and XML entities", async () => {
    const buffer = await word(`<w:p><w:r><w:t>First &amp; </w:t><w:t>second.</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table paragraph.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`);
    expect((await parseDocumentBuffer(buffer, "memo.docx")).segments).toMatchObject([
      { kind: "paragraph", label: "Paragraph 1", text: "First & second." },
      { kind: "paragraph", label: "Paragraph 2", text: "Table paragraph." },
    ]);
  });

  it("uses explicit Word page boundaries, even in the middle of a paragraph", async () => {
    const buffer = await word('<w:p><w:r><w:t>Before.</w:t></w:r><w:r><w:br w:type="page"/><w:t>After.</w:t></w:r></w:p>');
    expect((await parseDocumentBuffer(buffer, "memo.docx")).segments).toMatchObject([
      { kind: "page", label: "Page 1", text: "Before." },
      { kind: "page", label: "Page 2", text: "After." },
    ]);
  });

  it("preserves multibyte Office text across ZIP stream chunks", async () => {
    const prefix = "<w:document><w:p><w:r><w:t>";
    const text = "a".repeat(16_383 - prefix.length) + "é";
    const buffer = await officeFile({ "word/document.xml": `${prefix}${text}</w:t></w:r></w:p></w:document>` });
    expect((await parseDocumentBuffer(buffer, "memo.docx")).text).toBe(text);
  });

  it("rejects Office parts that expand beyond the XML parsing limit", async () => {
    const zip = new JSZip();
    zip.file("word/document.xml", " ".repeat(32 * 1024 * 1024 + 1));
    const buffer = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    await expect(parseDocumentBuffer(buffer, "too-large.docx")).rejects.toThrow("Office document expands beyond the parsing limit.");
  });

  it("extracts slides in numeric order and ignores notes", async () => {
    const slide = (text: string) => `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const buffer = await officeFile({
      "ppt/slides/slide10.xml": slide("Tenth."),
      "ppt/slides/slide2.xml": slide("Second."),
      "ppt/notesSlides/notesSlide2.xml": slide("Notes, not slide text."),
    });
    expect((await parseDocumentBuffer(buffer, "deck.pptx")).segments).toMatchObject([
      { kind: "slide", label: "Slide 2", text: "Second." },
      { kind: "slide", label: "Slide 10", text: "Tenth." },
    ]);
  });

  it("uses worksheet relationships, resolves shared and inline text, and skips empty cells", async () => {
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const sheet = (cells: string) => `<worksheet ${ns}><sheetData><row>${cells}</row></sheetData></worksheet>`;
    const buffer = await officeFile({
      "xl/workbook.xml": `<workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>
        <sheet name="Summary &amp; notes" sheetId="7" r:id="rId2"/><sheet name="Other" sheetId="4" r:id="rId1"/>
      </sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
      </Relationships>`,
      "xl/sharedStrings.xml": `<sst ${ns}><si><r><t>Shared </t></r><r><t>text.</t></r></si></sst>`,
      "xl/worksheets/sheet1.xml": sheet('<c r="A1" t="inlineStr"><is><t>Inline.</t></is></c><c r="B1"/>'),
      "xl/worksheets/sheet2.xml": sheet('<c r="B4" t="s"><v>0</v></c><c r="C4"><v>010.25</v></c>'),
    });
    expect((await parseDocumentBuffer(buffer, "data.xlsx")).segments).toMatchObject([
      { kind: "cell", label: "Summary & notes!B4", text: "Shared text." },
      { kind: "cell", label: "Summary & notes!C4", text: "010.25" },
      { kind: "cell", label: "Other!A1", text: "Inline." },
    ]);
  });

  it("uses the presentation order, not slide filenames or relationship order", async () => {
    const buffer = await officeFile({
      "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="second"/><p:sldId id="257" r:id="first"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="first" Target="slides/slide1.xml"/><Relationship Id="second" Target="/ppt/slides/slide2.xml"/></Relationships>',
      "ppt/slides/slide1.xml": "<a:p><a:r><a:t>Last.</a:t></a:r></a:p>",
      "ppt/slides/slide2.xml": "<a:p><a:r><a:t>First.</a:t></a:r></a:p>",
      "ppt/slides/slide3.xml": "<a:p><a:r><a:t>Not in this presentation.</a:t></a:r></a:p>",
    });
    expect((await parseDocumentBuffer(buffer, "reordered.pptx")).segments).toMatchObject([
      { label: "Slide 1", text: "First." }, { label: "Slide 2", text: "Last." },
    ]);
  });

  it("preserves PowerPoint soft breaks between runs and citation offsets", async () => {
    const buffer = await officeFile({
      "ppt/slides/slide1.xml": "<a:p><a:r><a:t>First</a:t></a:r><a:br/><a:r><a:t>second.</a:t></a:r></a:p>",
    });
    const { text, segments } = await parseDocumentBuffer(buffer, "soft-break.pptx");
    expect(text).toBe("First\nsecond.");
    expect(findCitationInSegments("First second.", segments)).toMatchObject({ matchStart: 0, matchEnd: text.length });
  });

  it("normalizes relative Office relationship targets", async () => {
    const buffer = await officeFile({
      "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId r:id="slide"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="slide" Target="../ppt/./slides//tmp/../slide1.xml"/></Relationships>',
      "ppt/slides/slide1.xml": "<a:p><a:r><a:t>Synthetic slide.</a:t></a:r></a:p>",
    });
    expect((await parseDocumentBuffer(buffer, "relative.pptx")).text).toBe("Synthetic slide.");
  });

  it("ignores section slide IDs and entries without relationships in the main list", async () => {
    const buffer = await officeFile({
      "ppt/presentation.xml": `<p:presentation>
        <p:extLst><p:ext><p14:sectionLst><p14:section><p14:sldIdLst><p14:sldId id="257"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst>
        <p:sldIdLst><p:sldId id="256"/><p:sldId id="257" r:id="slide"/></p:sldIdLst>
      </p:presentation>`,
      "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="slide" Target="slides/slide7.xml"/></Relationships>',
      "ppt/slides/slide7.xml": "<a:p><a:r><a:t>A sectioned slide.</a:t></a:r></a:p>",
    });
    expect((await parseDocumentBuffer(buffer, "sectioned.pptx")).segments).toMatchObject([
      { label: "Slide 1", text: "A sectioned slide." },
    ]);
  });

  it("limits expanded shared cell values cumulatively, including separators", async () => {
    const value = "x".repeat((MAX_DOCUMENT_CHARS - 2) / 2);
    const workbook = (cells: number) => officeFile({
      "xl/workbook.xml": '<workbook><sheets><sheet name="Data"/></sheets></workbook>',
      "xl/sharedStrings.xml": `<sst><si><t>${value}</t></si></sst>`,
      "xl/worksheets/sheet1.xml": `<worksheet>${Array.from({ length: cells }, (_, n) => `<c r="A${n + 1}" t="s"><v>0</v></c>`).join("")}</worksheet>`,
    });
    expect((await parseDocumentBuffer(await workbook(2), "limit.xlsx")).text).toHaveLength(MAX_DOCUMENT_CHARS);
    await expect(parseDocumentBuffer(await workbook(3), "limit.xlsx")).rejects.toThrow("exceeds the 60,000-character limit");
  });

  it("retains TXT and offsets, including CRLF line wraps within paragraphs", async () => {
    const text = "First line\r\nstill first.\r\n \r\nSecond paragraph.";
    const parsed = await parseDocumentBuffer(new TextEncoder().encode(text), "memo.txt");
    expect(parsed.text).toBe(text);
    expect(parsed.segments).toMatchObject([
      { kind: "paragraph", label: "Paragraph 1", text: "First line\r\nstill first." },
      { kind: "paragraph", label: "Paragraph 2", text: "Second paragraph." },
    ]);
    for (const s of parsed.segments) expect(text.slice(s.startOffset, s.endOffset)).toBe(s.text);
  });

  it("handles empty text and rejects unsupported and corrupt files", async () => {
    expect((await parseDocumentBuffer(new Uint8Array(), "empty.txt")).segments).toEqual([]);
    await expect(parseDocumentBuffer(new Uint8Array(), "image.png")).rejects.toThrow("Unsupported file format");
    await expect(parseDocumentBuffer(new Uint8Array(), "corrupt.docx")).rejects.toThrow();
  });
});

describe("findCitationInSegments", () => {
  it("maps normalized punctuation and whitespace back to original UTF-16 offsets", () => {
    const segments = buildPlainTextSegments("  🔍 Header\n\n  “Quoted”\n\tword — with an ellipsis… and more.");
    const location = findCitationInSegments('"Quoted" word - with an ellipsis...', segments);
    expect(location?.segment.label).toBe("Paragraph 2");
    expect(location?.segment.text.slice(location.matchStart, location.matchEnd)).toBe("“Quoted”\n\tword — with an ellipsis…");
    expect(location?.matchStart).toBe(2);
    expect(findCitationInSegments("Header", segments)?.matchStart).toBe(5);
  });

  it("does not match blank citations, paraphrases, or passages outside a single segment", () => {
    const segments = buildPlainTextSegments("First paragraph.\n\nSecond paragraph.");
    expect(findCitationInSegments("   ", segments)).toBeNull();
    expect(findCitationInSegments("first paragraph.", segments)).toBeNull();
    expect(findCitationInSegments("paragraph. Second", segments)).toBeNull();
    expect(findCitationInSegments("First", [])).toBeNull();
  });
});
