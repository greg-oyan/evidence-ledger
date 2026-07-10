import { readFileSync } from "node:fs";

import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import {
  chunkSourceText,
  parsePrimaryMemo,
  parseSourceFile,
  parseSourcePack,
  parsedSourceFromDocxRawText,
  parsedSourceFromPdfPages,
  SOURCE_CHUNK_CHARACTERS,
  SOURCE_CHUNK_OVERLAP_CHARACTERS,
} from "../parser";

const textEncoder = new TextEncoder();

function minimalPdf(text: string): Uint8Array {
  const escaped = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(pdf, "latin1"));
}

async function minimalDocx(text: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.folder("_rels")?.file(
    ".rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.folder("word")?.file(
    "document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:sectPr/></w:body>
</w:document>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

describe("TXT and CSV parsing", () => {
  it("parses TXT bytes without changing exact source text", async () => {
    const text = "First line\r\nSecond line with café.\n";
    const parsed = await parseSourceFile({
      filename: "notes.txt",
      mimeType: "text/plain; charset=utf-8",
      data: Buffer.from(text, "utf8"),
    });

    expect(parsed).toMatchObject({
      id: "source-1",
      filename: "notes.txt",
      mimeType: "text/plain",
      format: "txt",
      byteLength: Buffer.byteLength(text),
      text,
    });
    expect(parsed.chunks).toHaveLength(1);
    expect(parsed.chunks[0]).toMatchObject({
      sectionId: "document",
      chunkIndex: 0,
      text,
      charStart: 0,
      charEnd: text.length,
    });
  });

  it("parses CSV as exact UTF-8 source text", async () => {
    const csv = 'quarter,revenue,note\nQ1,120,"pilot, synthetic"\n';
    const parsed = await parseSourceFile({
      filename: "results.csv",
      mimeType: "text/csv",
      data: textEncoder.encode(csv),
    });

    expect(parsed.format).toBe("csv");
    expect(parsed.text).toBe(csv);
    expect(parsed.chunks[0].text).toBe(csv);
  });

  it("accepts a structural in-memory File without requiring a filesystem path", async () => {
    const data = textEncoder.encode("file-like contents");
    const parsed = await parseSourceFile({
      name: "browser-file.txt",
      type: "text/plain",
      size: data.byteLength,
      async arrayBuffer() {
        return data.slice().buffer;
      },
    });

    expect(parsed.text).toBe("file-like contents");
  });

  it("rejects invalid UTF-8 rather than silently replacing bytes", async () => {
    await expect(
      parseSourceFile({
        filename: "invalid.txt",
        mimeType: "text/plain",
        data: new Uint8Array([0xc3, 0x28]),
      }),
    ).rejects.toMatchObject({
      code: "invalid_utf8",
      filename: "invalid.txt",
    });
  });
});

describe("format-specific metadata helpers", () => {
  it("parses an in-memory PDF and preserves its page metadata", async () => {
    const parsed = await parseSourceFile({
      filename: "measured-results.pdf",
      mimeType: "application/pdf",
      data: minimalPdf("PDF evidence confirms 42 completed reviews."),
    });

    expect(parsed.format).toBe("pdf");
    expect(parsed.pageCount).toBe(1);
    expect(parsed.text).toContain("PDF evidence confirms 42 completed reviews.");
    expect(parsed.chunks[0]).toMatchObject({ pageNumber: 1, sectionId: "page-1" });
  });

  it("parses an in-memory DOCX without a filesystem path", async () => {
    const parsed = await parseSourceFile({
      filename: "board-exhibit.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      data: await minimalDocx("DOCX evidence confirms the signed annual price."),
    });

    expect(parsed.format).toBe("docx");
    expect(parsed.text).toContain("DOCX evidence confirms the signed annual price.");
    expect(parsed.chunks[0]).toMatchObject({ sectionId: "document" });
  });

  it("preserves PDF page numbers, section identifiers, and exact page text", () => {
    const pages = ["Page one exact evidence.", "", "Page three exact evidence."];
    const parsed = parsedSourceFromPdfPages(
      {
        id: "source-2",
        filename: "exhibit.pdf",
        mimeType: "application/pdf",
        byteLength: 1234,
      },
      pages,
    );

    expect(parsed.pageCount).toBe(3);
    expect(parsed.text).toBe(pages.join("\n"));
    expect(parsed.chunks.map(({ pageNumber, sectionId, text }) => ({
      pageNumber,
      sectionId,
      text,
    }))).toEqual([
      {
        pageNumber: 1,
        sectionId: "page-1",
        text: pages[0],
      },
      {
        pageNumber: 3,
        sectionId: "page-3",
        text: pages[2],
      },
    ]);
  });

  it("accounts for reported blank PDF pages not present in extracted text", () => {
    const parsed = parsedSourceFromPdfPages(
      {
        id: "source-1",
        filename: "scanned.pdf",
        mimeType: "application/pdf",
        byteLength: 50,
      },
      ["page one"],
      2,
    );

    expect(parsed.pageCount).toBe(2);
    expect(parsed.text).toBe("page one\n");
  });

  it("preserves Mammoth raw DOCX text exactly", () => {
    const rawText = "Heading\n\nParagraph one.\r\nParagraph two.\n";
    const parsed = parsedSourceFromDocxRawText(
      {
        id: "source-3",
        filename: "interviews.docx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        byteLength: 4321,
      },
      rawText,
    );

    expect(parsed.text).toBe(rawText);
    expect(parsed.chunks[0]).toMatchObject({
      filename: "interviews.docx",
      sectionId: "document",
      text: rawText,
    });
  });
});

describe("exact overlapping chunk metadata", () => {
  it("uses bounded exact substrings with the configured overlap", () => {
    const sourceText = Array.from(
      { length: 3_500 },
      (_, index) => String.fromCharCode(65 + (index % 26)),
    ).join("");
    const chunks = chunkSourceText({
      sourceId: "source-1",
      filename: "long.txt",
      format: "txt",
      sectionId: "document",
      text: sourceText,
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(SOURCE_CHUNK_CHARACTERS);
      expect(chunk.text).toBe(
        sourceText.slice(chunk.charStart, chunk.charEnd),
      );
      expect(chunk.id).toBe(
        `source-1:document:chunk-${chunk.chunkIndex + 1}`,
      );
    }
    for (let index = 1; index < chunks.length; index += 1) {
      expect(chunks[index].charStart).toBe(
        chunks[index - 1].charEnd - SOURCE_CHUNK_OVERLAP_CHARACTERS,
      );
      expect(
        chunks[index - 1].text.slice(-SOURCE_CHUNK_OVERLAP_CHARACTERS),
      ).toBe(chunks[index].text.slice(0, SOURCE_CHUNK_OVERLAP_CHARACTERS));
    }
  });

  it("rejects unsafe chunk/overlap configurations", () => {
    expect(() =>
      chunkSourceText({
        sourceId: "source-1",
        filename: "notes.txt",
        format: "txt",
        sectionId: "document",
        text: "contents",
        chunkCharacters: 10,
        overlapCharacters: 10,
      }),
    ).toThrow(RangeError);
  });
});

describe("primary memo and pack parsing", () => {
  it("parses the primary memo separately and binds the transient source bytes", async () => {
    const pack = await parseSourcePack(
      {
        filename: "memo.txt",
        mimeType: "text/plain",
        text: "The primary memo makes a measurable claim.",
      },
      [
        {
          filename: "evidence.txt",
          mimeType: "text/plain",
          data: textEncoder.encode("Exact supporting evidence."),
        },
        {
          filename: "metrics.csv",
          mimeType: "text/csv",
          data: textEncoder.encode("metric,value\naccuracy,92%"),
        },
      ],
    );

    expect(pack.primaryMemo.text).toContain("primary memo");
    expect(pack.sources.map((source) => source.format)).toEqual(["txt", "csv"]);
    expect(pack.totalSourceBytes).toBe(
      pack.sources.reduce((total, source) => total + source.byteLength, 0),
    );
    expect(pack.totalPdfPages).toBe(0);
    expect(pack.packHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("accepts an in-memory primary memo upload", async () => {
    const memo = await parsePrimaryMemo({
      filename: "memo.txt",
      mimeType: "text/plain",
      data: textEncoder.encode("Uploaded memo text"),
    });

    expect(memo).toMatchObject({
      filename: "memo.txt",
      format: "txt",
      text: "Uploaded memo text",
      characterCount: 18,
    });
  });
});

describe("no upload persistence", () => {
  it("has no filesystem imports or path-based parser input", () => {
    const parserSource = readFileSync(
      new URL("../parser.ts", import.meta.url),
      "utf8",
    );

    expect(parserSource).not.toMatch(
      /(?:from\s*|import\s*\()\s*["'](?:node:)?fs(?:\/promises)?["']/,
    );
    expect(parserSource).not.toMatch(/\bwriteFile(?:Sync)?\b/);
    expect(parserSource).not.toMatch(/\bcreateWriteStream\b/);
    expect(parserSource).not.toMatch(/\bpath\s*:\s*/);
  });
});
