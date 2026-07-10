import type { SourceFormat } from "./types";

const MIB = 1024 * 1024;

export const SOURCE_PACK_LIMITS = Object.freeze({
  maxSourceFiles: 6,
  maxFileBytes: 2 * MIB,
  maxTotalSourceBytes: 3 * MIB,
  maxPdfPagesPerFile: 40,
  maxTotalPdfPages: 80,
  maxPrimaryMemoCharacters: 60_000,
  maxParsedCharactersPerFile: 120_000,
  maxTotalParsedCharacters: 240_000,
  maxTotalChunks: 240,
});

export const SUPPORTED_SOURCE_TYPES: Readonly<
  Record<SourceFormat, { extension: `.${string}`; mimeTypes: readonly string[] }>
> = Object.freeze({
  pdf: {
    extension: ".pdf",
    mimeTypes: ["application/pdf"],
  },
  docx: {
    extension: ".docx",
    mimeTypes: [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
  },
  txt: {
    extension: ".txt",
    mimeTypes: ["text/plain"],
  },
  csv: {
    extension: ".csv",
    mimeTypes: ["text/csv", "application/csv", "text/comma-separated-values"],
  },
});

export type SourcePackLimitErrorCode =
  | "invalid_filename"
  | "unsupported_file_extension"
  | "unsupported_mime_type"
  | "mime_type_mismatch"
  | "invalid_file_size"
  | "too_many_source_files"
  | "source_file_too_large"
  | "total_source_bytes_exceeded"
  | "invalid_pdf_page_count"
  | "pdf_page_limit_exceeded"
  | "total_pdf_pages_exceeded"
  | "primary_memo_too_long"
  | "source_text_too_large"
  | "total_parsed_text_exceeded"
  | "total_chunks_exceeded";

export class SourcePackLimitError extends Error {
  readonly code: SourcePackLimitErrorCode;
  readonly details: Readonly<Record<string, string | number>>;

  constructor(
    code: SourcePackLimitErrorCode,
    message: string,
    details: Record<string, string | number> = {},
  ) {
    super(message);
    this.name = "SourcePackLimitError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export interface SourceFileMetadata {
  filename: string;
  mimeType?: string;
  byteLength: number;
}

export interface PdfPageMetadata {
  filename: string;
  pageCount: number;
}

export interface ParsedSourceLimitMetadata {
  filename: string;
  characterCount: number;
  chunkCount: number;
}

function normalizedMimeType(mimeType: string | undefined): string {
  return (mimeType ?? "").split(";", 1)[0].trim().toLowerCase();
}

function extensionFor(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot).toLowerCase() : "";
}

export function resolveSourceFormat(
  filename: string,
  mimeType?: string,
): SourceFormat {
  if (!filename.trim()) {
    throw new SourcePackLimitError(
      "invalid_filename",
      "Every source file must have a filename.",
    );
  }

  const extension = extensionFor(filename);
  const entry = Object.entries(SUPPORTED_SOURCE_TYPES).find(
    ([, definition]) => definition.extension === extension,
  ) as [SourceFormat, (typeof SUPPORTED_SOURCE_TYPES)[SourceFormat]] | undefined;

  if (!entry) {
    throw new SourcePackLimitError(
      "unsupported_file_extension",
      `Unsupported source file extension for ${filename}. Use PDF, DOCX, TXT, or CSV.`,
      { filename },
    );
  }

  const [format, definition] = entry;
  const normalizedMime = normalizedMimeType(mimeType);

  // Browsers may omit the media type. The known extension remains mandatory.
  if (!normalizedMime || normalizedMime === "application/octet-stream") {
    return format;
  }

  const allSupportedMimeTypes = Object.values(SUPPORTED_SOURCE_TYPES).flatMap(
    ({ mimeTypes }) => mimeTypes,
  );
  if (!allSupportedMimeTypes.includes(normalizedMime)) {
    throw new SourcePackLimitError(
      "unsupported_mime_type",
      `Unsupported media type for ${filename}. Use PDF, DOCX, TXT, or CSV.`,
      { filename, mimeType: normalizedMime },
    );
  }

  if (!definition.mimeTypes.includes(normalizedMime)) {
    throw new SourcePackLimitError(
      "mime_type_mismatch",
      `The media type does not match the extension for ${filename}.`,
      { filename, mimeType: normalizedMime },
    );
  }

  return format;
}

export function assertSourceFilesWithinLimits(
  files: readonly SourceFileMetadata[],
): void {
  if (files.length > SOURCE_PACK_LIMITS.maxSourceFiles) {
    throw new SourcePackLimitError(
      "too_many_source_files",
      `A source pack may contain at most ${SOURCE_PACK_LIMITS.maxSourceFiles} source files.`,
      {
        actual: files.length,
        maximum: SOURCE_PACK_LIMITS.maxSourceFiles,
      },
    );
  }

  let totalBytes = 0;
  for (const file of files) {
    resolveSourceFormat(file.filename, file.mimeType);

    if (!Number.isSafeInteger(file.byteLength) || file.byteLength < 0) {
      throw new SourcePackLimitError(
        "invalid_file_size",
        `Invalid file size for ${file.filename}.`,
        { filename: file.filename, actual: file.byteLength },
      );
    }
    if (file.byteLength > SOURCE_PACK_LIMITS.maxFileBytes) {
      throw new SourcePackLimitError(
        "source_file_too_large",
        `${file.filename} exceeds the ${SOURCE_PACK_LIMITS.maxFileBytes}-byte per-file limit.`,
        {
          filename: file.filename,
          actual: file.byteLength,
          maximum: SOURCE_PACK_LIMITS.maxFileBytes,
        },
      );
    }
    totalBytes += file.byteLength;
  }

  if (totalBytes > SOURCE_PACK_LIMITS.maxTotalSourceBytes) {
    throw new SourcePackLimitError(
      "total_source_bytes_exceeded",
      `Source files exceed the ${SOURCE_PACK_LIMITS.maxTotalSourceBytes}-byte total limit.`,
      {
        actual: totalBytes,
        maximum: SOURCE_PACK_LIMITS.maxTotalSourceBytes,
      },
    );
  }
}

export function assertPdfPagesWithinLimits(
  pdfs: readonly PdfPageMetadata[],
): void {
  let totalPages = 0;
  for (const pdf of pdfs) {
    if (!Number.isSafeInteger(pdf.pageCount) || pdf.pageCount <= 0) {
      throw new SourcePackLimitError(
        "invalid_pdf_page_count",
        `Invalid PDF page count for ${pdf.filename}.`,
        { filename: pdf.filename, actual: pdf.pageCount },
      );
    }
    if (pdf.pageCount > SOURCE_PACK_LIMITS.maxPdfPagesPerFile) {
      throw new SourcePackLimitError(
        "pdf_page_limit_exceeded",
        `${pdf.filename} exceeds the ${SOURCE_PACK_LIMITS.maxPdfPagesPerFile}-page per-PDF limit.`,
        {
          filename: pdf.filename,
          actual: pdf.pageCount,
          maximum: SOURCE_PACK_LIMITS.maxPdfPagesPerFile,
        },
      );
    }
    totalPages += pdf.pageCount;
  }

  if (totalPages > SOURCE_PACK_LIMITS.maxTotalPdfPages) {
    throw new SourcePackLimitError(
      "total_pdf_pages_exceeded",
      `PDF sources exceed the ${SOURCE_PACK_LIMITS.maxTotalPdfPages}-page total limit.`,
      {
        actual: totalPages,
        maximum: SOURCE_PACK_LIMITS.maxTotalPdfPages,
      },
    );
  }
}

export function assertPrimaryMemoWithinLimits(text: string): void {
  if (text.length > SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters) {
    throw new SourcePackLimitError(
      "primary_memo_too_long",
      `The primary memo exceeds the ${SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters}-character limit.`,
      {
        actual: text.length,
        maximum: SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters,
      },
    );
  }
}

export function assertParsedSourcesWithinLimits(
  sources: readonly ParsedSourceLimitMetadata[],
): void {
  let totalCharacters = 0;
  let totalChunks = 0;
  for (const source of sources) {
    if (source.characterCount > SOURCE_PACK_LIMITS.maxParsedCharactersPerFile) {
      throw new SourcePackLimitError(
        "source_text_too_large",
        `${source.filename} contains more than ${SOURCE_PACK_LIMITS.maxParsedCharactersPerFile.toLocaleString()} parsed characters.`,
        {
          filename: source.filename,
          actual: source.characterCount,
          maximum: SOURCE_PACK_LIMITS.maxParsedCharactersPerFile,
        },
      );
    }
    totalCharacters += source.characterCount;
    totalChunks += source.chunkCount;
  }
  if (totalCharacters > SOURCE_PACK_LIMITS.maxTotalParsedCharacters) {
    throw new SourcePackLimitError(
      "total_parsed_text_exceeded",
      `The source pack contains more than ${SOURCE_PACK_LIMITS.maxTotalParsedCharacters.toLocaleString()} parsed characters in total.`,
      {
        actual: totalCharacters,
        maximum: SOURCE_PACK_LIMITS.maxTotalParsedCharacters,
      },
    );
  }
  if (totalChunks > SOURCE_PACK_LIMITS.maxTotalChunks) {
    throw new SourcePackLimitError(
      "total_chunks_exceeded",
      `The source pack produces more than ${SOURCE_PACK_LIMITS.maxTotalChunks.toLocaleString()} retrieval chunks.`,
      { actual: totalChunks, maximum: SOURCE_PACK_LIMITS.maxTotalChunks },
    );
  }
}
