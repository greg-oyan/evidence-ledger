import {
  assertPdfPagesWithinLimits,
  assertPrimaryMemoWithinLimits,
  assertParsedSourcesWithinLimits,
  assertSourceFilesWithinLimits,
  resolveSourceFormat,
  SUPPORTED_SOURCE_TYPES,
} from "./limits";
import { computeSourcePackHash } from "./packHash";
import type {
  InMemoryBinary,
  ParsedPrimaryMemo,
  ParsedSource,
  ParsedSourcePack,
  PrimaryMemoInput,
  SourceChunk,
  SourceFileInput,
  SourceFormat,
} from "./types";

export const SOURCE_CHUNK_CHARACTERS = 1_500;
export const SOURCE_CHUNK_OVERLAP_CHARACTERS = 200;

export type SourcePackParseErrorCode =
  | "invalid_upload"
  | "invalid_utf8"
  | "pdf_parse_failed"
  | "docx_parse_failed";

export class SourcePackParseError extends Error {
  readonly code: SourcePackParseErrorCode;
  readonly filename: string;

  constructor(
    code: SourcePackParseErrorCode,
    filename: string,
    message: string,
  ) {
    super(message);
    this.name = "SourcePackParseError";
    this.code = code;
    this.filename = filename;
  }
}

interface LoadedSourceFile {
  filename: string;
  mimeType: string;
  format: SourceFormat;
  bytes: Uint8Array;
}

export interface ChunkSourceTextOptions {
  sourceId: string;
  filename: string;
  format: SourceFormat;
  sectionId: string;
  text: string;
  pageNumber?: number;
  chunkCharacters?: number;
  overlapCharacters?: number;
}

export interface ParsedSourceTextMetadata {
  id: string;
  filename: string;
  mimeType: string;
  format: SourceFormat;
  byteLength: number;
}

function isInMemorySourceFile(
  input: SourceFileInput,
): input is Extract<SourceFileInput, { data: InMemoryBinary }> {
  return "data" in input;
}

function asBytes(data: InMemoryBinary): Uint8Array {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data.slice(0));
  }
  return Uint8Array.from(
    new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  );
}

function inputMetadata(input: SourceFileInput): {
  filename: string;
  mimeType?: string;
  byteLength: number;
} {
  if (isInMemorySourceFile(input)) {
    return {
      filename: input.filename,
      mimeType: input.mimeType,
      byteLength: input.data.byteLength,
    };
  }

  return {
    filename: input.name,
    mimeType: input.type,
    byteLength: input.size,
  };
}

async function loadSourceFile(input: SourceFileInput): Promise<LoadedSourceFile> {
  const metadata = inputMetadata(input);
  const format = resolveSourceFormat(metadata.filename, metadata.mimeType);
  const bytes = isInMemorySourceFile(input)
    ? asBytes(input.data)
    : new Uint8Array(await input.arrayBuffer());
  const mimeType =
    metadata.mimeType?.split(";", 1)[0].trim().toLowerCase() ||
    SUPPORTED_SOURCE_TYPES[format].mimeTypes[0];

  return { filename: metadata.filename, mimeType, format, bytes };
}

function decodeUtf8(bytes: Uint8Array, filename: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new SourcePackParseError(
      "invalid_utf8",
      filename,
      `${filename} is not valid UTF-8 text.`,
    );
  }
}

/**
 * Split one parsed section into overlapping, bounded exact substrings.
 * Offsets always refer to the unmodified section text.
 */
export function chunkSourceText({
  sourceId,
  filename,
  format,
  sectionId,
  text,
  pageNumber,
  chunkCharacters = SOURCE_CHUNK_CHARACTERS,
  overlapCharacters = SOURCE_CHUNK_OVERLAP_CHARACTERS,
}: ChunkSourceTextOptions): SourceChunk[] {
  if (
    !Number.isSafeInteger(chunkCharacters) ||
    chunkCharacters <= 0 ||
    !Number.isSafeInteger(overlapCharacters) ||
    overlapCharacters < 0 ||
    overlapCharacters >= chunkCharacters
  ) {
    throw new RangeError(
      "Chunk size must be positive and overlap must be smaller than the chunk size.",
    );
  }

  if (text.length === 0) return [];

  const chunks: SourceChunk[] = [];
  const step = chunkCharacters - overlapCharacters;
  for (let start = 0; start < text.length; start += step) {
    const end = Math.min(start + chunkCharacters, text.length);
    const chunkIndex = chunks.length;
    chunks.push({
      id: `${sourceId}:${sectionId}:chunk-${chunkIndex + 1}`,
      sourceId,
      filename,
      format,
      pageNumber,
      sectionId,
      chunkIndex,
      text: text.slice(start, end),
      charStart: start,
      charEnd: end,
    });
    if (end === text.length) break;
  }
  return chunks;
}

function buildSingleSectionSource(
  metadata: ParsedSourceTextMetadata,
  text: string,
): ParsedSource {
  return {
    ...metadata,
    text,
    chunks: chunkSourceText({
      sourceId: metadata.id,
      filename: metadata.filename,
      format: metadata.format,
      sectionId: "document",
      text,
    }),
  };
}

/** Build PDF metadata/chunks from already-extracted per-page text. */
export function parsedSourceFromPdfPages(
  metadata: Omit<ParsedSourceTextMetadata, "format">,
  pages: readonly string[],
  reportedPageCount: number = pages.length,
): ParsedSource {
  assertPdfPagesWithinLimits([
    { filename: metadata.filename, pageCount: reportedPageCount },
  ]);

  const normalizedPages = Array.from(
    { length: reportedPageCount },
    (_, index) => pages[index] ?? "",
  );
  const chunks = normalizedPages.flatMap((text, index) =>
    chunkSourceText({
      sourceId: metadata.id,
      filename: metadata.filename,
      format: "pdf",
      sectionId: `page-${index + 1}`,
      pageNumber: index + 1,
      text,
    }),
  );

  return {
    ...metadata,
    format: "pdf",
    pageCount: reportedPageCount,
    text: normalizedPages.join("\n"),
    chunks,
  };
}

/** Build DOCX metadata/chunks from Mammoth's unmodified raw-text result. */
export function parsedSourceFromDocxRawText(
  metadata: Omit<ParsedSourceTextMetadata, "format">,
  rawText: string,
): ParsedSource {
  return buildSingleSectionSource({ ...metadata, format: "docx" }, rawText);
}

async function extractPdfSource(
  loaded: LoadedSourceFile,
  sourceId: string,
): Promise<ParsedSource> {
  try {
    const { extractText } = await import("unpdf");
    const result = await extractText(Uint8Array.from(loaded.bytes), {
      mergePages: false,
    });
    return parsedSourceFromPdfPages(
      {
        id: sourceId,
        filename: loaded.filename,
        mimeType: loaded.mimeType,
        byteLength: loaded.bytes.byteLength,
      },
      result.text,
      result.totalPages,
    );
  } catch (error) {
    // Preserve deliberate page-limit errors instead of masking them as parsing.
    if (error instanceof Error && error.name === "SourcePackLimitError") {
      throw error;
    }
    throw new SourcePackParseError(
      "pdf_parse_failed",
      loaded.filename,
      `Could not parse ${loaded.filename} as a PDF.`,
    );
  }
}

async function extractDocxSource(
  loaded: LoadedSourceFile,
  sourceId: string,
): Promise<ParsedSource> {
  try {
    const mammothModule = await import("mammoth");
    const result = await mammothModule.default.extractRawText({
      buffer: Buffer.from(loaded.bytes),
    });
    return parsedSourceFromDocxRawText(
      {
        id: sourceId,
        filename: loaded.filename,
        mimeType: loaded.mimeType,
        byteLength: loaded.bytes.byteLength,
      },
      result.value,
    );
  } catch {
    throw new SourcePackParseError(
      "docx_parse_failed",
      loaded.filename,
      `Could not parse ${loaded.filename} as a DOCX file.`,
    );
  }
}

async function parseLoadedSource(
  loaded: LoadedSourceFile,
  sourceIndex: number,
): Promise<ParsedSource> {
  const sourceId = `source-${sourceIndex + 1}`;
  if (loaded.format === "pdf") {
    return extractPdfSource(loaded, sourceId);
  }
  if (loaded.format === "docx") {
    return extractDocxSource(loaded, sourceId);
  }

  return buildSingleSectionSource(
    {
      id: sourceId,
      filename: loaded.filename,
      mimeType: loaded.mimeType,
      format: loaded.format,
      byteLength: loaded.bytes.byteLength,
    },
    decodeUtf8(loaded.bytes, loaded.filename),
  );
}

async function loadAndValidateSources(
  inputs: readonly SourceFileInput[],
): Promise<LoadedSourceFile[]> {
  assertSourceFilesWithinLimits(inputs.map(inputMetadata));
  const loaded = await Promise.all(inputs.map(loadSourceFile));

  // A structural File implementation can misreport size, so enforce limits on
  // the actual bytes as well as before reading them.
  assertSourceFilesWithinLimits(
    loaded.map((file) => ({
      filename: file.filename,
      mimeType: file.mimeType,
      byteLength: file.bytes.byteLength,
    })),
  );
  return loaded;
}

async function parseLoadedSources(
  loaded: readonly LoadedSourceFile[],
): Promise<ParsedSource[]> {
  const parsed: ParsedSource[] = [];
  const pdfPages: { filename: string; pageCount: number }[] = [];

  for (const [index, file] of loaded.entries()) {
    const source = await parseLoadedSource(file, index);
    parsed.push(source);
    assertParsedSourcesWithinLimits(
      parsed.map((candidate) => ({
        filename: candidate.filename,
        characterCount: candidate.text.length,
        chunkCount: candidate.chunks.length,
      })),
    );
    if (source.format === "pdf") {
      pdfPages.push({
        filename: source.filename,
        pageCount: source.pageCount ?? 0,
      });
      assertPdfPagesWithinLimits(pdfPages);
    }
  }
  return parsed;
}

export async function parseSourceFile(
  input: SourceFileInput,
  sourceIndex = 0,
): Promise<ParsedSource> {
  const [loaded] = await loadAndValidateSources([input]);
  return parseLoadedSource(loaded, sourceIndex);
}

export async function parseSourceFiles(
  inputs: readonly SourceFileInput[],
): Promise<ParsedSource[]> {
  return parseLoadedSources(await loadAndValidateSources(inputs));
}

function isPrimaryMemoTextInput(
  input: PrimaryMemoInput,
): input is Extract<PrimaryMemoInput, { text: string }> {
  return "text" in input;
}

export async function parsePrimaryMemo(
  input: PrimaryMemoInput,
): Promise<ParsedPrimaryMemo> {
  if (isPrimaryMemoTextInput(input)) {
    assertPrimaryMemoWithinLimits(input.text);
    const format = resolveSourceFormat(input.filename, input.mimeType);
    return {
      filename: input.filename,
      mimeType:
        input.mimeType?.split(";", 1)[0].trim().toLowerCase() ||
        SUPPORTED_SOURCE_TYPES[format].mimeTypes[0],
      format,
      text: input.text,
      characterCount: input.text.length,
    };
  }

  const parsed = await parseSourceFile(input);
  assertPrimaryMemoWithinLimits(parsed.text);
  return {
    filename: parsed.filename,
    mimeType: parsed.mimeType,
    format: parsed.format,
    byteLength: parsed.byteLength,
    pageCount: parsed.pageCount,
    text: parsed.text,
    characterCount: parsed.text.length,
  };
}

export async function parseSourcePack(
  primaryMemoInput: PrimaryMemoInput,
  sourceInputs: readonly SourceFileInput[],
): Promise<ParsedSourcePack> {
  const primaryMemo = await parsePrimaryMemo(primaryMemoInput);
  const loadedSources = await loadAndValidateSources(sourceInputs);
  const sources = await parseLoadedSources(loadedSources);
  const totalSourceBytes = sources.reduce(
    (total, source) => total + source.byteLength,
    0,
  );
  const totalPdfPages = sources.reduce(
    (total, source) => total + (source.pageCount ?? 0),
    0,
  );

  return {
    packHash: computeSourcePackHash(
      {
        filename: primaryMemo.filename,
        mimeType: primaryMemo.mimeType,
        text: primaryMemo.text,
      },
      loadedSources.map((source) => ({
        filename: source.filename,
        mimeType: source.mimeType,
        bytes: source.bytes,
      })),
    ),
    primaryMemo,
    sources,
    totalSourceBytes,
    totalPdfPages,
  };
}
