export const SOURCE_PACK_STATUSES = [
  "Verified by source",
  "Partially verified",
  "Source conflicts with claim",
  "Evidence not provided",
  "Not independently verifiable",
] as const;

export type SourcePackStatus = (typeof SOURCE_PACK_STATUSES)[number];

export const SOURCE_FORMATS = ["pdf", "docx", "txt", "csv"] as const;

export type SourceFormat = (typeof SOURCE_FORMATS)[number];

/** Binary upload data held in memory. ArrayBufferView includes Node Buffer. */
export type InMemoryBinary = ArrayBuffer | ArrayBufferView;

export interface InMemorySourceFile {
  filename: string;
  mimeType?: string;
  data: InMemoryBinary;
}

/** Structural subset of the web File API so callers are not coupled to a runtime. */
export interface SourceFileLike {
  name: string;
  type?: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type SourceFileInput = InMemorySourceFile | SourceFileLike;

export interface PrimaryMemoTextInput {
  filename: string;
  mimeType?: string;
  text: string;
}

export type PrimaryMemoInput = PrimaryMemoTextInput | SourceFileInput;

export interface SourceChunk {
  /** Stable within a parsed pack and derived from source/page/chunk indexes. */
  id: string;
  sourceId: string;
  filename: string;
  format: SourceFormat;
  /** One-based PDF page number. Omitted for formats without page boundaries. */
  pageNumber?: number;
  /** Stable, human-readable location such as page-2 or document. */
  sectionId: string;
  /** Zero-based chunk index within the section. */
  chunkIndex: number;
  /** Exact substring of the parsed section text; never model-generated. */
  text: string;
  /** UTF-16 offsets within the section text, end-exclusive. */
  charStart: number;
  charEnd: number;
}

export interface ParsedSource {
  id: string;
  filename: string;
  mimeType: string;
  format: SourceFormat;
  byteLength: number;
  /** Present for PDF sources, including zero-text pages. */
  pageCount?: number;
  /** Exact parser output, with PDF pages joined by a single newline. */
  text: string;
  chunks: SourceChunk[];
}

export interface ParsedPrimaryMemo {
  filename: string;
  mimeType: string;
  format?: SourceFormat;
  byteLength?: number;
  pageCount?: number;
  text: string;
  characterCount: number;
}

export interface ParsedSourcePack {
  /** SHA-256 over canonical filenames, media types, and original bytes/text. */
  packHash: string;
  primaryMemo: ParsedPrimaryMemo;
  sources: ParsedSource[];
  totalSourceBytes: number;
  totalPdfPages: number;
}

export type RetrievalStrategy =
  | "semantic"
  | "query_expansion"
  | "alternate_terminology"
  | "targeted_source";

export interface RetrievalAttempt {
  /** One-based attempt number. */
  attempt: number;
  strategy: RetrievalStrategy;
  query: string;
  alternateTerms?: string[];
  targetSourceIds?: string[];
  targetFileNames?: string[];
  candidateChunkIds: string[];
  /** Similarity scores aligned by index with candidateChunkIds. */
  scores: number[];
  /** Why this pass ran or stopped, suitable for reviewer-facing diagnostics. */
  reason: string;
  evidenceSufficient: boolean;
  latencyMs: number;
}

export interface SourceCitation {
  sourceId: string;
  chunkId: string;
  filename: string;
  pageNumber?: number;
  sectionId: string;
  /** Exact text selected from parsed source content. */
  quote: string;
  /** Must be true before a citation is rendered. */
  exactMatchVerified: boolean;
}

export interface SourcePackClaim {
  id: string;
  claimText: string;
  /** Claim taxonomy emitted by the primary-memo extractor. */
  claimType: string;
  /** Exact sentence or passage in the primary memo from which the claim came. */
  sourceSentence: string;
  status: SourcePackStatus;
  citations: SourceCitation[];
  retrievalAttempts: RetrievalAttempt[];
  judgeExplanation: string;
  /** Required whenever status is not Verified by source. */
  evidenceRequest?: string;
}

export interface SourcePackMetrics {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  embeddingCalls: number;
  embeddingTexts: number;
  anthropicCalls: number;
  latencyMs: number;
  embeddingLatencyMs: number;
  anthropicLatencyMs: number;
  estimatedCostUsd: number;
  anthropicCostUsd: number;
  embeddingCostUsd: number;
  retrievalRetryCount: number;
}

export type SourcePackSummary = Record<SourcePackStatus, number>;

export interface SourcePackReport {
  packHash: string;
  primaryMemoFilename: string;
  generatedAt: string;
  rubricVersion: string;
  summary: SourcePackSummary;
  claims: SourcePackClaim[];
  metrics: SourcePackMetrics;
  verifierStats: {
    checked: number;
    passed: number;
    dropped: number;
  };
  warnings: string[];
}

export type SourcePackStage =
  | "validating"
  | "parsing"
  | "extracting_claims"
  | "retrieving"
  | "judging"
  | "verifying_quotes"
  | "complete";

export type SourcePackEvent =
  | {
      type: "progress";
      stage: SourcePackStage;
      message: string;
      claimId?: string;
      completed?: number;
      total?: number;
    }
  | { type: "report"; report: SourcePackReport }
  | { type: "error"; message: string; retryable: boolean };
