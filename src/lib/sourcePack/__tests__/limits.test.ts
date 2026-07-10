import { describe, expect, it } from "vitest";

import {
  assertPdfPagesWithinLimits,
  assertParsedSourcesWithinLimits,
  assertPrimaryMemoWithinLimits,
  assertSourceFilesWithinLimits,
  resolveSourceFormat,
  SOURCE_PACK_LIMITS,
  SourcePackLimitError,
} from "../limits";

function expectLimitCode(run: () => void, code: SourcePackLimitError["code"]): void {
  try {
    run();
    throw new Error("Expected a source-pack limit error");
  } catch (error) {
    expect(error).toBeInstanceOf(SourcePackLimitError);
    expect((error as SourcePackLimitError).code).toBe(code);
  }
}

describe("source file type validation", () => {
  it.each([
    ["report.PDF", "application/pdf", "pdf"],
    [
      "report.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "docx",
    ],
    ["notes.txt", "text/plain; charset=utf-8", "txt"],
    ["data.csv", "text/csv", "csv"],
    ["data.csv", "application/octet-stream", "csv"],
    ["notes.txt", "", "txt"],
  ])("accepts %s with %s", (filename, mimeType, expected) => {
    expect(resolveSourceFormat(filename, mimeType)).toBe(expected);
  });

  it("rejects an empty filename", () => {
    expectLimitCode(
      () => resolveSourceFormat(" ", "text/plain"),
      "invalid_filename",
    );
  });

  it("rejects an unsupported extension", () => {
    expectLimitCode(
      () => resolveSourceFormat("image.png", "image/png"),
      "unsupported_file_extension",
    );
  });

  it("rejects an unsupported MIME type", () => {
    expectLimitCode(
      () => resolveSourceFormat("notes.txt", "image/png"),
      "unsupported_mime_type",
    );
  });

  it("rejects a supported MIME type that conflicts with the extension", () => {
    expectLimitCode(
      () => resolveSourceFormat("notes.txt", "application/pdf"),
      "mime_type_mismatch",
    );
  });
});

describe("source byte and file-count limits", () => {
  it("accepts every byte/count boundary exactly", () => {
    expect(() =>
      assertSourceFilesWithinLimits([
        {
          filename: "first.txt",
          mimeType: "text/plain",
          byteLength: SOURCE_PACK_LIMITS.maxFileBytes,
        },
        {
          filename: "second.csv",
          mimeType: "text/csv",
          byteLength:
            SOURCE_PACK_LIMITS.maxTotalSourceBytes -
            SOURCE_PACK_LIMITS.maxFileBytes,
        },
        ...Array.from({ length: 4 }, (_, index) => ({
          filename: `empty-${index}.txt`,
          mimeType: "text/plain",
          byteLength: 0,
        })),
      ]),
    ).not.toThrow();
  });

  it("rejects more than six supporting files", () => {
    expectLimitCode(
      () =>
        assertSourceFilesWithinLimits(
          Array.from({ length: 7 }, (_, index) => ({
            filename: `source-${index}.txt`,
            byteLength: 1,
          })),
        ),
      "too_many_source_files",
    );
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid byte length %s",
    (byteLength) => {
      expectLimitCode(
        () =>
          assertSourceFilesWithinLimits([
            { filename: "source.txt", byteLength },
          ]),
        "invalid_file_size",
      );
    },
  );

  it("rejects a file larger than 2 MiB", () => {
    expectLimitCode(
      () =>
        assertSourceFilesWithinLimits([
          {
            filename: "source.txt",
            byteLength: SOURCE_PACK_LIMITS.maxFileBytes + 1,
          },
        ]),
      "source_file_too_large",
    );
  });

  it("rejects source files totaling more than 3 MiB", () => {
    expectLimitCode(
      () =>
        assertSourceFilesWithinLimits([
          {
            filename: "first.txt",
            byteLength: SOURCE_PACK_LIMITS.maxFileBytes,
          },
          {
            filename: "second.txt",
            byteLength:
              SOURCE_PACK_LIMITS.maxTotalSourceBytes -
              SOURCE_PACK_LIMITS.maxFileBytes +
              1,
          },
        ]),
      "total_source_bytes_exceeded",
    );
  });
});

describe("PDF page limits", () => {
  it("accepts exact per-file and total boundaries", () => {
    expect(() =>
      assertPdfPagesWithinLimits([
        { filename: "one.pdf", pageCount: 40 },
        { filename: "two.pdf", pageCount: 40 },
      ]),
    ).not.toThrow();
  });

  it.each([0, -1, 2.5])("rejects invalid PDF page count %s", (pageCount) => {
    expectLimitCode(
      () => assertPdfPagesWithinLimits([{ filename: "one.pdf", pageCount }]),
      "invalid_pdf_page_count",
    );
  });

  it("rejects a PDF over 40 pages", () => {
    expectLimitCode(
      () =>
        assertPdfPagesWithinLimits([
          {
            filename: "long.pdf",
            pageCount: SOURCE_PACK_LIMITS.maxPdfPagesPerFile + 1,
          },
        ]),
      "pdf_page_limit_exceeded",
    );
  });

  it("rejects PDFs totaling over 80 pages", () => {
    expectLimitCode(
      () =>
        assertPdfPagesWithinLimits([
          { filename: "one.pdf", pageCount: 27 },
          { filename: "two.pdf", pageCount: 27 },
          { filename: "three.pdf", pageCount: 27 },
        ]),
      "total_pdf_pages_exceeded",
    );
  });
});

describe("primary memo character limit", () => {
  it("accepts exactly 60,000 characters", () => {
    expect(() =>
      assertPrimaryMemoWithinLimits(
        "x".repeat(SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters),
      ),
    ).not.toThrow();
  });

  it("rejects the first character over the limit", () => {
    expectLimitCode(
      () =>
        assertPrimaryMemoWithinLimits(
          "x".repeat(SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters + 1),
        ),
      "primary_memo_too_long",
    );
  });
});

describe("parsed source text and chunk limits", () => {
  it("accepts exact parsed-text and chunk boundaries", () => {
    expect(() =>
      assertParsedSourcesWithinLimits([
        {
          filename: "one.txt",
          characterCount: SOURCE_PACK_LIMITS.maxParsedCharactersPerFile,
          chunkCount: 120,
        },
        {
          filename: "two.txt",
          characterCount:
            SOURCE_PACK_LIMITS.maxTotalParsedCharacters -
            SOURCE_PACK_LIMITS.maxParsedCharactersPerFile,
          chunkCount: SOURCE_PACK_LIMITS.maxTotalChunks - 120,
        },
      ]),
    ).not.toThrow();
  });

  it("rejects oversized decompressed text from one source", () => {
    expectLimitCode(
      () =>
        assertParsedSourcesWithinLimits([
          {
            filename: "compressed.docx",
            characterCount: SOURCE_PACK_LIMITS.maxParsedCharactersPerFile + 1,
            chunkCount: 1,
          },
        ]),
      "source_text_too_large",
    );
  });

  it("rejects excessive parsed text across the pack", () => {
    expectLimitCode(
      () =>
        assertParsedSourcesWithinLimits(
          Array.from({ length: 3 }, (_, index) => ({
            filename: `${index}.txt`,
            characterCount: 80_001,
            chunkCount: 1,
          })),
        ),
      "total_parsed_text_exceeded",
    );
  });

  it("rejects excessive retrieval chunks", () => {
    expectLimitCode(
      () =>
        assertParsedSourcesWithinLimits([
          {
            filename: "fragmented.pdf",
            characterCount: 1_000,
            chunkCount: SOURCE_PACK_LIMITS.maxTotalChunks + 1,
          },
        ]),
      "total_chunks_exceeded",
    );
  });
});
