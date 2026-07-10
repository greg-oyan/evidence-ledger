import type {
  RetrievalAttempt,
  RetrievalStrategy,
  SourceChunk,
} from "./types";
import {
  MAX_RETRIEVAL_ATTEMPTS as CONFIGURED_MAX_RETRIEVAL_ATTEMPTS,
  MAX_SOURCE_CANDIDATES_PER_ATTEMPT,
} from "../config";

/** One initial search plus at most two retries. */
export const MAX_RETRIEVAL_ATTEMPTS = CONFIGURED_MAX_RETRIEVAL_ATTEMPTS;
export const MAX_RETRIEVAL_RETRIES = MAX_RETRIEVAL_ATTEMPTS - 1;

/** A claim never carries more than this many source chunks into a judge call. */
export const MAX_CANDIDATE_CHUNKS = MAX_SOURCE_CANDIDATES_PER_ATTEMPT;

export interface RankedSourceChunk {
  chunk: SourceChunk;
  score: number;
}

export type ChunkEmbeddingIndex =
  | ReadonlyMap<string, readonly number[]>
  | Readonly<Record<string, readonly number[]>>;

export interface RankChunksOptions {
  limit?: number;
  targetFileNames?: readonly string[];
  targetSourceIds?: readonly string[];
}

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function boundedCandidateLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_CANDIDATE_CHUNKS;
  return Math.min(MAX_CANDIDATE_CHUNKS, Math.max(1, Math.trunc(value)));
}

function getEmbedding(
  index: ChunkEmbeddingIndex,
  chunkId: string,
): readonly number[] | undefined {
  const mapLike = index as ReadonlyMap<string, readonly number[]>;
  if (typeof mapLike.get === "function") return mapLike.get(chunkId);
  return (index as Readonly<Record<string, readonly number[]>>)[chunkId];
}

/**
 * Cosine similarity is used only to rank candidate evidence. It does not
 * decide whether a claim is verified.
 */
export function cosineSimilarity(
  left: readonly number[],
  right: readonly number[],
): number {
  if (left.length === 0 || left.length !== right.length) {
    throw new RangeError("Embedding vectors must be non-empty and have equal dimensions.");
  }

  let dotProduct = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;

  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue)) {
      throw new TypeError("Embedding vectors may contain only finite numbers.");
    }
    dotProduct += leftValue * rightValue;
    leftMagnitude += leftValue * leftValue;
    rightMagnitude += rightValue * rightValue;
  }

  if (leftMagnitude === 0 || rightMagnitude === 0) return 0;
  return dotProduct / Math.sqrt(leftMagnitude * rightMagnitude);
}

/**
 * Deterministically returns the highest-scoring chunks. Filename matching is
 * case-insensitive; score ties are broken by stable chunk ID.
 */
export function rankChunksBySimilarity(
  queryEmbedding: readonly number[],
  chunks: readonly SourceChunk[],
  chunkEmbeddings: ChunkEmbeddingIndex,
  options: RankChunksOptions = {},
): RankedSourceChunk[] {
  const targetFileNames = new Set(
    (options.targetFileNames ?? []).map((filename) => filename.toLocaleLowerCase()),
  );
  const targetSourceIds = new Set(options.targetSourceIds ?? []);
  const hasFileTargets = targetFileNames.size > 0;
  const hasSourceTargets = targetSourceIds.size > 0;

  return chunks
    .filter((chunk) => {
      if (hasFileTargets && !targetFileNames.has(chunk.filename.toLocaleLowerCase())) {
        return false;
      }
      if (hasSourceTargets && !targetSourceIds.has(chunk.sourceId)) return false;
      return true;
    })
    .flatMap((chunk) => {
      const embedding = getEmbedding(chunkEmbeddings, chunk.id);
      if (!embedding) return [];
      return [{ chunk, score: cosineSimilarity(queryEmbedding, embedding) }];
    })
    .sort((left, right) => right.score - left.score || compareIds(left.chunk.id, right.chunk.id))
    .slice(0, boundedCandidateLimit(options.limit));
}

export type RetrievalDecision =
  | "sufficient"
  | "insufficient"
  | "not_independently_verifiable";

export interface RetrievalSearchRequest {
  claim: string;
  attempt: number;
  strategy: RetrievalStrategy;
  query: string;
  alternateTerms: readonly string[];
  targetFileNames: readonly string[];
  targetSourceIds: readonly string[];
  limit: number;
}

export interface RetrievalAssessment {
  decision: RetrievalDecision;
  reason: string;
  /** Optional plan hints used by the next bounded retrieval pass. */
  expandedQuery?: string;
  alternateTerms?: readonly string[];
  targetFileNames?: readonly string[];
  targetSourceIds?: readonly string[];
}

export interface RetrievalAssessmentRequest {
  claim: string;
  attempt: number;
  strategy: RetrievalStrategy;
  query: string;
  candidates: readonly RankedSourceChunk[];
  priorAttempts: readonly RetrievalAttempt[];
}

export interface TargetedRetrievalPlan {
  query?: string;
  alternateTerms?: readonly string[];
  targetFileNames?: readonly string[];
  targetSourceIds?: readonly string[];
}

export interface BoundedRetrievalDependencies {
  retrieve(request: RetrievalSearchRequest): Promise<readonly RankedSourceChunk[]>;
  assess(request: RetrievalAssessmentRequest): Promise<RetrievalAssessment>;
  expandQuery?(request: {
    claim: string;
    query: string;
    candidates: readonly RankedSourceChunk[];
  }): Promise<string>;
  planTargetedRetrieval?(request: {
    claim: string;
    query: string;
    candidates: readonly RankedSourceChunk[];
  }): Promise<TargetedRetrievalPlan>;
  now?: () => number;
}

export interface BoundedRetrievalOptions {
  maxAttempts?: number;
  candidateLimit?: number;
}

export interface BoundedRetrievalResult {
  candidates: RankedSourceChunk[];
  attempts: RetrievalAttempt[];
  stopReason: RetrievalDecision | "max_attempts";
  retryCount: number;
}

function cleanStrings(values: readonly string[] | undefined): string[] {
  return Array.from(
    new Set((values ?? []).map((value) => value.trim()).filter((value) => value.length > 0)),
  );
}

function normalizeCandidates(
  candidates: readonly RankedSourceChunk[],
  limit: number,
): RankedSourceChunk[] {
  const byChunkId = new Map<string, RankedSourceChunk>();
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.score)) continue;
    const prior = byChunkId.get(candidate.chunk.id);
    if (!prior || candidate.score > prior.score) byChunkId.set(candidate.chunk.id, candidate);
  }
  return Array.from(byChunkId.values())
    .sort((left, right) => right.score - left.score || compareIds(left.chunk.id, right.chunk.id))
    .slice(0, limit);
}

function mergeCandidatePools(
  current: readonly RankedSourceChunk[],
  incoming: readonly RankedSourceChunk[],
  limit: number,
): RankedSourceChunk[] {
  return normalizeCandidates([...current, ...incoming], limit);
}

function boundedAttemptCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_RETRIEVAL_ATTEMPTS;
  return Math.min(MAX_RETRIEVAL_ATTEMPTS, Math.max(1, Math.trunc(value)));
}

function defaultExpandedQuery(claim: string): string {
  return `${claim} supporting evidence source data methodology results`;
}

/**
 * Bounded agentic retrieval. The injected assessor may decide that candidates
 * are sufficient, but only the deterministic source verifier may authorize a
 * rendered citation or final source-backed status.
 */
export async function runBoundedRetrieval(
  claim: string,
  dependencies: BoundedRetrievalDependencies,
  options: BoundedRetrievalOptions = {},
): Promise<BoundedRetrievalResult> {
  const normalizedClaim = claim.trim();
  if (normalizedClaim.length === 0) throw new Error("A claim is required for retrieval.");

  const maxAttempts = boundedAttemptCount(options.maxAttempts);
  const candidateLimit = boundedCandidateLimit(options.candidateLimit);
  const now = dependencies.now ?? Date.now;
  const attempts: RetrievalAttempt[] = [];
  let candidatePool: RankedSourceChunk[] = [];
  let query = normalizedClaim;
  let alternateTerms: string[] = [];
  let targetFileNames: string[] = [];
  let targetSourceIds: string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const strategy: RetrievalStrategy =
      attempt === 1 ? "semantic" : attempt === 2 ? "query_expansion" : "targeted_source";
    const startedAt = now();
    const retrieved = normalizeCandidates(
      await dependencies.retrieve({
        claim: normalizedClaim,
        attempt,
        strategy,
        query,
        alternateTerms,
        targetFileNames,
        targetSourceIds,
        limit: candidateLimit,
      }),
      candidateLimit,
    );
    candidatePool = mergeCandidatePools(candidatePool, retrieved, candidateLimit);

    const assessment = await dependencies.assess({
      claim: normalizedClaim,
      attempt,
      strategy,
      query,
      candidates: candidatePool,
      priorAttempts: attempts,
    });
    const elapsed = Math.max(0, now() - startedAt);
    attempts.push({
      attempt,
      strategy,
      query,
      alternateTerms: [...alternateTerms],
      targetFileNames: [...targetFileNames],
      targetSourceIds: targetSourceIds.length > 0 ? [...targetSourceIds] : undefined,
      candidateChunkIds: retrieved.map(({ chunk }) => chunk.id),
      scores: retrieved.map(({ score }) => score),
      reason: assessment.reason.trim() || assessment.decision,
      evidenceSufficient: assessment.decision === "sufficient",
      latencyMs: elapsed,
    });

    if (assessment.decision === "sufficient") {
      return {
        candidates: candidatePool,
        attempts,
        stopReason: "sufficient",
        retryCount: attempts.length - 1,
      };
    }
    if (assessment.decision === "not_independently_verifiable") {
      return {
        candidates: candidatePool,
        attempts,
        stopReason: "not_independently_verifiable",
        retryCount: attempts.length - 1,
      };
    }
    if (attempt === maxAttempts) break;

    if (attempt === 1) {
      const expandedByDependency = dependencies.expandQuery
        ? await dependencies.expandQuery({
            claim: normalizedClaim,
            query,
            candidates: candidatePool,
          })
        : undefined;
      query =
        expandedByDependency?.trim() ||
        assessment.expandedQuery?.trim() ||
        defaultExpandedQuery(normalizedClaim);
      continue;
    }

    const targetedPlan = dependencies.planTargetedRetrieval
      ? await dependencies.planTargetedRetrieval({
          claim: normalizedClaim,
          query,
          candidates: candidatePool,
        })
      : {};
    alternateTerms = cleanStrings(
      targetedPlan.alternateTerms ?? assessment.alternateTerms ?? ["source data", "measured result"],
    );
    targetFileNames = cleanStrings(
      targetedPlan.targetFileNames ?? assessment.targetFileNames,
    );
    targetSourceIds = cleanStrings(targetedPlan.targetSourceIds ?? assessment.targetSourceIds);
    query =
      targetedPlan.query?.trim() ||
      [query, ...alternateTerms].filter((part) => part.length > 0).join(" ");
  }

  return {
    candidates: candidatePool,
    attempts,
    stopReason: "max_attempts",
    retryCount: attempts.length - 1,
  };
}
