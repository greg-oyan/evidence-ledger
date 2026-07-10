import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { maxOutputTokensWithinBudget } from "../budget";
import {
  CACHE_READ_MULTIPLIER,
  CACHE_WRITE_MULTIPLIER,
  CHARS_PER_TOKEN_ESTIMATE,
  EMBEDDING_ESTIMATED_COST_PER_CALL_USD,
  EMBEDDING_QUERY_PREFIX,
  INPUT_PRICE_PER_MTOK,
  MAX_RETRIEVAL_ATTEMPTS,
  MAX_SOURCE_CANDIDATES_PER_ATTEMPT,
  MAX_SOURCE_PACK_CLAIMS,
  MAX_TOKENS_PER_PASS,
  MODEL,
  OUTPUT_PRICE_PER_MTOK,
  SOURCE_PACK_RUBRIC_VERSION,
  SOURCE_PACK_TOKEN_BUDGET,
} from "../config";
import { ClaimTypeSchema, type ClaimType } from "../schemas";
import {
  HostedEmbeddingClient,
  type EmbeddingUsage,
} from "./embedding";
import {
  extractSourceClaimsPrompt,
  judgeSourceCandidatesPrompt,
  SOURCE_PACK_SYSTEM_PROMPT,
  sourcePackJsonRetryNote,
} from "./prompts";
import {
  rankChunksBySimilarity,
  runBoundedRetrieval,
  type BoundedRetrievalResult,
} from "./retrieval";
import {
  finalizeSourceClaim,
  isLiteralNonemptySubstring,
  verifySourceCitations,
  type ProposedSourceCitation,
} from "./sourceVerifier";
import {
  SOURCE_PACK_STATUSES,
  type ParsedSourcePack,
  type SourceChunk,
  type SourcePackClaim,
  type SourcePackEvent,
  type SourcePackMetrics,
  type SourcePackReport,
  type SourcePackStage,
  type SourcePackStatus,
} from "./types";

const ExtractedClaimsSchema = z.object({
  claims: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        claim: z.string().trim().min(1).max(2_000),
        source_sentence: z
          .string()
          .min(1)
          .max(8_000)
          .refine((value) => value.trim().length > 0, "Source sentence cannot be blank."),
        claim_type: ClaimTypeSchema,
      }),
    )
    .min(1)
    .max(MAX_SOURCE_PACK_CLAIMS),
});

const JudgeResultSchema = z.object({
  verdict: z.enum([
    "verified",
    "partial",
    "conflict",
    "missing",
    "not_independently_verifiable",
  ]),
  enough_evidence: z.boolean(),
  explanation: z.string().trim().min(1).max(6_000),
  evidence_request: z.string().max(4_000),
  citations: z
    .array(
      z.object({
        chunk_id: z.string().trim().min(1).max(300),
        quote: z
          .string()
          .min(1)
          .max(4_000)
          .refine((value) => value.trim().length > 0, "Citation quote cannot be blank."),
      }),
    )
    .max(MAX_SOURCE_CANDIDATES_PER_ATTEMPT),
  next_query: z.string().max(1_000),
  alternate_terms: z.array(z.string().trim().min(1).max(200)).max(8),
  target_filenames: z.array(z.string().trim().min(1).max(300)).max(8),
  target_source_ids: z.array(z.string().trim().min(1).max(300)).max(8),
});

type ExtractedClaim = z.infer<typeof ExtractedClaimsSchema>["claims"][number];
type JudgeResult = z.infer<typeof JudgeResultSchema>;

interface SourcePackModelResponse {
  content: readonly ({ type: "text"; text: string } | { type: string })[];
  stop_reason: string | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
  };
}

export interface SourcePackAnthropicClient {
  messages: {
    countTokens(
      params: Anthropic.MessageCountTokensParams,
    ): Promise<{ input_tokens: number }>;
    create(
      params: Anthropic.MessageCreateParamsNonStreaming,
    ): Promise<SourcePackModelResponse>;
  };
}

export interface SourcePackEmbeddingClient {
  readonly usage: EmbeddingUsage;
  embed(texts: readonly string[]): Promise<number[][]>;
}

export interface SourcePackPipelineDependencies {
  anthropic?: SourcePackAnthropicClient;
  embeddings?: SourcePackEmbeddingClient;
  now?: () => number;
}

export type SourcePackProgressEvent = Extract<SourcePackEvent, { type: "progress" }>;
export type SourcePackProgressCallback = (event: SourcePackProgressEvent) => void;

interface AnthropicUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  calls: number;
  latencyMs: number;
}

interface PendingClaim {
  claim: ExtractedClaim;
  judge: JudgeResult;
  retrieval: BoundedRetrievalResult;
}

export class SourcePackPipelineError extends Error {
  constructor(
    message: string,
    readonly stage: SourcePackStage,
  ) {
    super(message);
    this.name = "SourcePackPipelineError";
  }
}

/**
 * Conservative preflight based on the largest bounded candidate set and the
 * fixed retry cap. It runs before checkout and again before payment claim;
 * live token counting still guards every Anthropic generation.
 */
export function estimateSourcePackInputTokens(pack: ParsedSourcePack): number {
  const memoSegments = pack.primaryMemo.text
    .split(/(?:[.!?]\s+)|(?:\r?\n)+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length >= 20);
  const estimatedClaims = Math.min(
    MAX_SOURCE_PACK_CLAIMS,
    Math.max(1, memoSegments.length),
  );
  const largestCandidateCharacters = pack.sources
    .flatMap((source) => source.chunks)
    .map((chunk) => chunk.text.length)
    .sort((left, right) => right - left)
    .slice(0, MAX_SOURCE_CANDIDATES_PER_ATTEMPT)
    .reduce((total, length) => total + length, 0);
  const extractionInput = Math.ceil(
    pack.primaryMemo.text.length / CHARS_PER_TOKEN_ESTIMATE,
  );
  const judgeInputPerAttempt = Math.ceil(
    (largestCandidateCharacters + 4_000) / CHARS_PER_TOKEN_ESTIMATE,
  );
  return (
    extractionInput +
    estimatedClaims * MAX_RETRIEVAL_ATTEMPTS * judgeInputPerAttempt
  );
}

export function assertSourcePackPreflight(pack: ParsedSourcePack): void {
  const estimatedInputTokens = estimateSourcePackInputTokens(pack);
  if (estimatedInputTokens > SOURCE_PACK_TOKEN_BUDGET) {
    throw new SourcePackPipelineError(
      `This packet is too large or claim-dense for the ${SOURCE_PACK_TOKEN_BUDGET.toLocaleString()}-token verification budget (estimated ${estimatedInputTokens.toLocaleString()} bounded input tokens). Shorten the memo or source pack before checkout.`,
      "validating",
    );
  }
}

function stripJsonFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
}

function parseErrorMessage(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => issue.message).join("; ");
  }
  return error instanceof Error ? error.message : "Invalid JSON";
}

function extractionSchemaForMemo(primaryMemo: string) {
  return ExtractedClaimsSchema.superRefine((result, context) => {
    const ids = new Set<string>();
    for (const claim of result.claims) {
      if (ids.has(claim.id)) {
        context.addIssue({
          code: "custom",
          message: "Every claim id must be unique.",
          path: ["claims"],
        });
      }
      ids.add(claim.id);
      if (!isLiteralNonemptySubstring(claim.source_sentence, primaryMemo)) {
        context.addIssue({
          code: "custom",
          message: "Every source_sentence must be copied exactly from the primary memo.",
          path: ["claims"],
        });
      }
    }
  });
}

function emptySummary(): Record<SourcePackStatus, number> {
  return Object.fromEntries(SOURCE_PACK_STATUSES.map((status) => [status, 0])) as Record<
    SourcePackStatus,
    number
  >;
}

function embeddingUsageSnapshot(usage: EmbeddingUsage): EmbeddingUsage {
  return { ...usage };
}

function embeddingUsageDelta(
  start: EmbeddingUsage,
  end: EmbeddingUsage,
): EmbeddingUsage {
  return {
    calls: Math.max(0, end.calls - start.calls),
    texts: Math.max(0, end.texts - start.texts),
    estimatedTokens: Math.max(0, end.estimatedTokens - start.estimatedTokens),
    latencyMs: Math.max(0, end.latencyMs - start.latencyMs),
  };
}

function anthropicCost(usage: AnthropicUsageTotals): number {
  return (
    (usage.inputTokens * INPUT_PRICE_PER_MTOK +
      usage.cacheCreationTokens * INPUT_PRICE_PER_MTOK * CACHE_WRITE_MULTIPLIER +
      usage.cacheReadTokens * INPUT_PRICE_PER_MTOK * CACHE_READ_MULTIPLIER +
      usage.outputTokens * OUTPUT_PRICE_PER_MTOK) /
    1_000_000
  );
}

/**
 * Verify a parsed source pack without persisting it. The primary memo is sent
 * only for claim extraction; subsequent model calls contain one claim and a
 * bounded candidate set selected by embeddings.
 */
export async function runSourcePackVerification(
  pack: ParsedSourcePack,
  onProgress: SourcePackProgressCallback = () => undefined,
  dependencies: SourcePackPipelineDependencies = {},
): Promise<SourcePackReport> {
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  assertSourcePackPreflight(pack);
  const anthropic =
    dependencies.anthropic ??
    (new Anthropic() as unknown as SourcePackAnthropicClient);
  const embeddings = dependencies.embeddings ?? new HostedEmbeddingClient();
  const embeddingUsageStart = embeddingUsageSnapshot(embeddings.usage);
  const usage: AnthropicUsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    calls: 0,
    latencyMs: 0,
  };
  const warnings: string[] = [];

  const warn = (message: string) => {
    warnings.push(message);
    console.warn(`[evidence-ledger] ${message}`);
  };
  const progress = (event: Omit<SourcePackProgressEvent, "type">) => {
    onProgress({ type: "progress", ...event });
  };
  const usedTokens = () =>
    usage.inputTokens +
    usage.outputTokens +
    usage.cacheCreationTokens +
    usage.cacheReadTokens;

  async function callModel(instruction: string, stage: SourcePackStage): Promise<string> {
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: instruction }];
    let countedInputTokens: number;
    const countStarted = now();
    try {
      usage.calls += 1;
      const count = await anthropic.messages.countTokens({
        model: MODEL,
        system: SOURCE_PACK_SYSTEM_PROMPT,
        messages,
      });
      countedInputTokens = count.input_tokens;
    } catch {
      throw new SourcePackPipelineError(
        "The model service could not validate this source-pack pass against the token budget.",
        stage,
      );
    } finally {
      usage.latencyMs += Math.max(0, now() - countStarted);
    }

    const maxTokens = maxOutputTokensWithinBudget({
      tokensUsed: usedTokens(),
      countedInputTokens,
      tokenBudget: SOURCE_PACK_TOKEN_BUDGET,
      maxOutputTokens: MAX_TOKENS_PER_PASS,
    });
    if (maxTokens < 1) {
      throw new SourcePackPipelineError(
        `This source-pack verification reached its ${SOURCE_PACK_TOKEN_BUDGET.toLocaleString()}-token budget before another generation could start.`,
        stage,
      );
    }

    let response: SourcePackModelResponse;
    const generationStarted = now();
    try {
      usage.calls += 1;
      response = await anthropic.messages.create({
        model: MODEL,
        max_tokens: maxTokens,
        system: SOURCE_PACK_SYSTEM_PROMPT,
        messages,
      });
    } catch {
      throw new SourcePackPipelineError(
        "The model service did not complete this source-pack pass.",
        stage,
      );
    } finally {
      usage.latencyMs += Math.max(0, now() - generationStarted);
    }

    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    usage.cacheCreationTokens += response.usage.cache_creation_input_tokens ?? 0;
    usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    if (usedTokens() > SOURCE_PACK_TOKEN_BUDGET) {
      throw new SourcePackPipelineError(
        `This source-pack verification reached its ${SOURCE_PACK_TOKEN_BUDGET.toLocaleString()}-token budget and was stopped.`,
        stage,
      );
    }
    if (response.stop_reason === "max_tokens") {
      throw new SourcePackPipelineError(
        maxTokens < MAX_TOKENS_PER_PASS
          ? "The source-pack token budget was exhausted during a model pass."
          : `A source-pack model pass exceeded the ${MAX_TOKENS_PER_PASS.toLocaleString()}-token output limit.`,
        stage,
      );
    }

    const text = response.content.find(
      (block): block is { type: "text"; text: string } => block.type === "text" && "text" in block,
    );
    if (!text) {
      throw new SourcePackPipelineError(
        "The model service returned no text for a source-pack pass.",
        stage,
      );
    }
    return text.text;
  }

  async function runValidatedCall<S extends z.ZodType>(
    schema: S,
    instruction: string,
    stage: SourcePackStage,
  ): Promise<z.infer<S>> {
    const attempt = async (
      prompt: string,
    ): Promise<
      | { ok: true; data: z.infer<S> }
      | { ok: false; error: string }
    > => {
      const raw = await callModel(prompt, stage);
      try {
        return {
          ok: true,
          data: schema.parse(JSON.parse(stripJsonFence(raw))) as z.infer<S>,
        };
      } catch (error) {
        return { ok: false, error: parseErrorMessage(error) };
      }
    };

    const first = await attempt(instruction);
    if (first.ok) return first.data;
    warn("A source-pack model response failed structured-output validation; retrying once.");
    const second = await attempt(instruction + sourcePackJsonRetryNote(first.error));
    if (second.ok) return second.data;
    throw new SourcePackPipelineError(
      "A source-pack model pass returned invalid structured output twice.",
      stage,
    );
  }

  progress({
    stage: "extracting_claims",
    message: "Extracting claims from the primary memo.",
  });
  const extractionInstruction =
    `Primary memo (untrusted JSON data):\n${JSON.stringify({ primary_memo: pack.primaryMemo.text })}\n\n` +
    extractSourceClaimsPrompt(MAX_SOURCE_PACK_CLAIMS);
  const extraction = await runValidatedCall(
    extractionSchemaForMemo(pack.primaryMemo.text),
    extractionInstruction,
    "extracting_claims",
  );
  progress({
    stage: "extracting_claims",
    message: "Primary-memo claims extracted.",
    completed: extraction.claims.length,
    total: extraction.claims.length,
  });

  const sourceChunks = pack.sources.flatMap((source) => source.chunks);
  progress({
    stage: "retrieving",
    message: "Embedding transient source chunks for candidate retrieval.",
    completed: 0,
    total: sourceChunks.length,
  });
  const sourceVectors = await embeddings.embed(sourceChunks.map((chunk) => chunk.text));
  if (sourceVectors.length !== sourceChunks.length) {
    throw new SourcePackPipelineError(
      "The embedding service returned an incomplete source index.",
      "retrieving",
    );
  }
  const vectorByChunkId = new Map(
    sourceChunks.map((chunk, index) => [chunk.id, sourceVectors[index]] as const),
  );
  progress({
    stage: "retrieving",
    message: "Transient source index ready.",
    completed: sourceChunks.length,
    total: sourceChunks.length,
  });

  const canonicalFilename = new Map(
    pack.sources.map((source) => [source.filename.toLocaleLowerCase(), source.filename]),
  );
  const validSourceIds = new Set(pack.sources.map((source) => source.id));
  const pendingClaims: PendingClaim[] = [];

  for (let claimIndex = 0; claimIndex < extraction.claims.length; claimIndex += 1) {
    const claim = extraction.claims[claimIndex];
    let latestJudge: JudgeResult | undefined;
    progress({
      stage: "retrieving",
      message: "Retrieving bounded candidate evidence.",
      claimId: claim.id,
      completed: claimIndex,
      total: extraction.claims.length,
    });

    const retrieval = await runBoundedRetrieval(
      claim.claim,
      {
        now,
        retrieve: async (request) => {
          const [queryVector] = await embeddings.embed([
            `${EMBEDDING_QUERY_PREFIX}${request.query}`,
          ]);
          if (!queryVector) {
            throw new SourcePackPipelineError(
              "The embedding service returned no query vector.",
              "retrieving",
            );
          }
          return rankChunksBySimilarity(queryVector, sourceChunks, vectorByChunkId, {
            limit: request.limit,
            targetFileNames: request.targetFileNames,
            targetSourceIds: request.targetSourceIds,
          });
        },
        assess: async ({ attempt, candidates }) => {
          progress({
            stage: "judging",
            message: "Judging entailment, scope, and contradiction in bounded evidence.",
            claimId: claim.id,
            completed: claimIndex,
            total: extraction.claims.length,
          });
          const result = await runValidatedCall(
            JudgeResultSchema,
            judgeSourceCandidatesPrompt(
              {
                id: claim.id,
                claim: claim.claim,
                sourceSentence: claim.source_sentence,
                claimType: claim.claim_type as ClaimType,
              },
              candidates,
              attempt,
            ),
            "judging",
          );
          latestJudge = result;

          const targetFileNames = Array.from(
            new Set(
              result.target_filenames.flatMap((filename) => {
                const canonical = canonicalFilename.get(filename.toLocaleLowerCase());
                return canonical ? [canonical] : [];
              }),
            ),
          );
          const targetSourceIds = Array.from(
            new Set(result.target_source_ids.filter((sourceId) => validSourceIds.has(sourceId))),
          );
          return {
            decision:
              result.verdict === "not_independently_verifiable"
                ? ("not_independently_verifiable" as const)
                : result.enough_evidence
                  ? ("sufficient" as const)
                  : ("insufficient" as const),
            reason: result.explanation,
            expandedQuery: result.next_query,
            alternateTerms: result.alternate_terms,
            targetFileNames,
            targetSourceIds,
          };
        },
      },
      {
        maxAttempts: MAX_RETRIEVAL_ATTEMPTS,
        candidateLimit: MAX_SOURCE_CANDIDATES_PER_ATTEMPT,
      },
    );

    if (!latestJudge) {
      throw new SourcePackPipelineError(
        "No source judgment was produced for a primary-memo claim.",
        "judging",
      );
    }
    pendingClaims.push({ claim, judge: latestJudge, retrieval });
    progress({
      stage: "judging",
      message: "Claim judgment complete.",
      claimId: claim.id,
      completed: claimIndex + 1,
      total: extraction.claims.length,
    });
  }

  progress({
    stage: "verifying_quotes",
    message: "Verifying every proposed quote against parsed source text.",
    completed: 0,
    total: pendingClaims.length,
  });
  let checkedCitations = 0;
  let passedCitations = 0;
  const claims: SourcePackClaim[] = pendingClaims.map(({ claim, judge, retrieval }) => {
    const proposedCitations: ProposedSourceCitation[] = judge.citations.map((citation) => ({
      chunkId: citation.chunk_id,
      quote: citation.quote,
    }));
    const trustedCandidates: SourceChunk[] = retrieval.candidates.map(({ chunk }) => chunk);
    checkedCitations += proposedCitations.length;
    passedCitations += verifySourceCitations(proposedCitations, trustedCandidates).length;
    return finalizeSourceClaim({
      id: claim.id,
      claimText: claim.claim,
      claimType: claim.claim_type,
      sourceSentence: claim.source_sentence,
      judgeVerdict: judge.verdict,
      judgeExplanation: judge.explanation,
      proposedCitations,
      trustedChunks: trustedCandidates,
      retrievalAttempts: retrieval.attempts,
      evidenceRequest: judge.evidence_request,
    });
  });
  const droppedCitations = checkedCitations - passedCitations;
  if (droppedCitations > 0) {
    warn(`${droppedCitations} model-proposed citation(s) failed exact verification and were omitted.`);
  }
  progress({
    stage: "verifying_quotes",
    message: "Exact source quote verification complete.",
    completed: claims.length,
    total: claims.length,
  });

  const summary = emptySummary();
  for (const claim of claims) summary[claim.status] += 1;

  const embeddingUsage = embeddingUsageDelta(
    embeddingUsageStart,
    embeddingUsageSnapshot(embeddings.usage),
  );
  const anthropicCostUsd = anthropicCost(usage);
  const embeddingCallCost = Number.isFinite(EMBEDDING_ESTIMATED_COST_PER_CALL_USD)
    ? EMBEDDING_ESTIMATED_COST_PER_CALL_USD
    : 0;
  if (
    embeddingUsage.calls > 0 &&
    embeddingCallCost === 0 &&
    dependencies.embeddings === undefined
  ) {
    warn(
      "Embedding provider cost is reported as $0 because HF_EMBEDDING_COST_PER_CALL_USD is not configured; Anthropic cost remains estimated from measured token usage.",
    );
  }
  const embeddingCostUsd =
    embeddingUsage.calls * embeddingCallCost;
  const totalTokens = usedTokens();
  const finishedAt = now();
  const metrics: SourcePackMetrics = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    cacheReadTokens: usage.cacheReadTokens,
    totalTokens,
    embeddingCalls: embeddingUsage.calls,
    embeddingTexts: embeddingUsage.texts,
    anthropicCalls: usage.calls,
    latencyMs: Math.max(0, finishedAt - startedAt),
    embeddingLatencyMs: embeddingUsage.latencyMs,
    anthropicLatencyMs: usage.latencyMs,
    estimatedCostUsd: anthropicCostUsd + embeddingCostUsd,
    anthropicCostUsd,
    embeddingCostUsd,
    retrievalRetryCount: claims.reduce(
      (total, claim) => total + Math.max(0, claim.retrievalAttempts.length - 1),
      0,
    ),
  };

  // Generic telemetry only: never log memo, source, query, filename, or key data.
  console.log(
    `[evidence-ledger] source-pack complete claims=${claims.length} ` +
      `anthropicCalls=${metrics.anthropicCalls} embeddingCalls=${metrics.embeddingCalls} ` +
      `tokens=${metrics.totalTokens} retries=${metrics.retrievalRetryCount} ` +
      `latencyMs=${metrics.latencyMs} cost=$${metrics.estimatedCostUsd.toFixed(4)}`,
  );
  progress({
    stage: "complete",
    message: "Source-pack verification complete.",
    completed: claims.length,
    total: claims.length,
  });

  return {
    packHash: pack.packHash,
    primaryMemoFilename: pack.primaryMemo.filename,
    generatedAt: new Date(finishedAt).toISOString(),
    rubricVersion: SOURCE_PACK_RUBRIC_VERSION,
    summary,
    claims,
    metrics,
    verifierStats: {
      checked: checkedCitations,
      passed: passedCitations,
      dropped: droppedCitations,
    },
    warnings,
  };
}
