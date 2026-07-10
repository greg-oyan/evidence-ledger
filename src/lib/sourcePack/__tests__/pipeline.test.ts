import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SOURCE_PACK_TOKEN_BUDGET } from "../../config";
import {
  assertSourcePackPreflight,
  estimateSourcePackInputTokens,
  runSourcePackVerification,
  SourcePackPipelineError,
  type SourcePackAnthropicClient,
  type SourcePackEmbeddingClient,
} from "../pipeline";
import type {
  ParsedSource,
  ParsedSourcePack,
  SourceChunk,
  SourceFormat,
} from "../types";

const MEMO_CLAIM = "The measured pilot reduced review time by 18 percent.";
const VERIFIED_QUOTE =
  "The measured pilot reduced review time by 18 percent across 240 cases.";

function sourceChunk(
  id: string,
  text: string,
  filename = "pilot-results.txt",
  sourceId = "source-1",
): SourceChunk {
  return {
    id,
    sourceId,
    filename,
    format: "txt",
    sectionId: "document",
    chunkIndex: Number(id.replace(/\D/g, "")) || 0,
    text,
    charStart: 0,
    charEnd: text.length,
  };
}

function parsedSource(
  id: string,
  filename: string,
  chunks: SourceChunk[],
  format: SourceFormat = "txt",
): ParsedSource {
  return {
    id,
    filename,
    mimeType: "text/plain",
    format,
    byteLength: chunks.reduce((total, chunk) => total + chunk.text.length, 0),
    text: chunks.map((chunk) => chunk.text).join("\n"),
    chunks,
  };
}

function packWithChunks(chunks?: SourceChunk[]): ParsedSourcePack {
  const sourceChunks =
    chunks ?? [sourceChunk("source-1:document:chunk-1", VERIFIED_QUOTE)];
  const grouped = new Map<string, SourceChunk[]>();
  for (const chunk of sourceChunks) {
    grouped.set(chunk.sourceId, [...(grouped.get(chunk.sourceId) ?? []), chunk]);
  }
  const sources = Array.from(grouped.entries()).map(([sourceId, groupedChunks]) =>
    parsedSource(sourceId, groupedChunks[0].filename, groupedChunks),
  );
  return {
    packHash: "test-pack-hash",
    primaryMemo: {
      filename: "primary-memo.txt",
      mimeType: "text/plain",
      format: "txt",
      text: `MEMO_ONLY_MARKER. ${MEMO_CLAIM}`,
      characterCount: `MEMO_ONLY_MARKER. ${MEMO_CLAIM}`.length,
    },
    sources,
    totalSourceBytes: sources.reduce((total, source) => total + source.byteLength, 0),
    totalPdfPages: 0,
  };
}

function extractionJson(sourceSentence = MEMO_CLAIM): string {
  return JSON.stringify({
    claims: [
      {
        id: "C1",
        claim: MEMO_CLAIM,
        source_sentence: sourceSentence,
        claim_type: "Fact assertion",
      },
    ],
  });
}

function judgeJson(
  overrides: Partial<{
    verdict: "verified" | "partial" | "conflict" | "missing" | "not_independently_verifiable";
    enough_evidence: boolean;
    explanation: string;
    evidence_request: string;
    citations: { chunk_id: string; quote: string }[];
    next_query: string;
    alternate_terms: string[];
    target_filenames: string[];
    target_source_ids: string[];
  }> = {},
): string {
  return JSON.stringify({
    verdict: "verified",
    enough_evidence: true,
    explanation: "The source directly entails the measured reduction and sample scope.",
    evidence_request: "",
    citations: [
      { chunk_id: "source-1:document:chunk-1", quote: VERIFIED_QUOTE },
    ],
    next_query: "",
    alternate_terms: [],
    target_filenames: [],
    target_source_ids: [],
    ...overrides,
  });
}

function fakeAnthropic(
  outputs: string[],
  countedTokens: number[] = [],
): {
  client: SourcePackAnthropicClient;
  countTokens: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
} {
  const queue = [...outputs];
  const countQueue = [...countedTokens];
  const countTokens = vi.fn(async () => ({ input_tokens: countQueue.shift() ?? 100 }));
  const create = vi.fn(async () => {
    const text = queue.shift();
    if (text === undefined) throw new Error("Test response queue exhausted.");
    return {
      content: [{ type: "text" as const, text }],
      stop_reason: null,
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_creation_input_tokens: 2,
        cache_read_input_tokens: 3,
      },
    };
  });
  return { client: { messages: { countTokens, create } }, countTokens, create };
}

class FakeEmbeddingClient implements SourcePackEmbeddingClient {
  readonly usage = { calls: 0, texts: 0, estimatedTokens: 0, latencyMs: 0 };
  readonly inputs: string[][] = [];

  async embed(texts: readonly string[]): Promise<number[][]> {
    this.inputs.push([...texts]);
    this.usage.calls += 1;
    this.usage.texts += texts.length;
    this.usage.estimatedTokens += texts.reduce(
      (total, text) => total + Math.ceil(text.length / 4),
      0,
    );
    this.usage.latencyMs += 5;
    return texts.map((text, index) => {
      if (texts.length === 1 && !text.includes("across 240 cases")) return [1, 0];
      if (text.includes("UNSELECTED_SOURCE_MARKER")) return [0, 1];
      return [1, (index + 1) / 100];
    });
  }
}

function messageText(call: unknown[]): string {
  const params = call[0] as Anthropic.MessageCreateParamsNonStreaming;
  const content = params.messages[0]?.content;
  return typeof content === "string" ? content : JSON.stringify(content);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("source-pack pipeline", () => {
  it("rejects a worst-case claim-dense pack during preflight", () => {
    const chunks = Array.from({ length: 5 }, (_, index) =>
      sourceChunk(`source-1:document:chunk-${index + 1}`, "x".repeat(1_500)),
    );
    const pack = packWithChunks(chunks);
    pack.primaryMemo.text = Array.from(
      { length: 20 },
      (_, index) => `Decision claim ${index + 1} requires independent verification evidence.`,
    ).join(" ");
    pack.primaryMemo.characterCount = pack.primaryMemo.text.length;

    expect(estimateSourcePackInputTokens(pack)).toBeGreaterThan(
      SOURCE_PACK_TOKEN_BUDGET,
    );
    expect(() => assertSourcePackPreflight(pack)).toThrow(SourcePackPipelineError);
    expect(() => assertSourcePackPreflight(packWithChunks())).not.toThrow();
  });

  it("extracts from only the memo, retrieves bounded chunks, verifies quotes, and accounts usage", async () => {
    const chunks = [
      sourceChunk("source-1:document:chunk-1", VERIFIED_QUOTE),
      ...Array.from({ length: 4 }, (_, index) =>
        sourceChunk(
          `source-1:document:chunk-${index + 2}`,
          `Background candidate ${index + 1} with no private marker.`,
        ),
      ),
      sourceChunk(
        "source-2:document:chunk-1",
        "UNSELECTED_SOURCE_MARKER must never enter a bounded judge prompt.",
        "private-appendix.txt",
        "source-2",
      ),
    ];
    const pack = packWithChunks(chunks);
    const model = fakeAnthropic(
      [extractionJson(), judgeJson()],
      [SOURCE_PACK_TOKEN_BUDGET - 1_000, 100],
    );
    const embeddings = new FakeEmbeddingClient();
    const events: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const report = await runSourcePackVerification(
      pack,
      (event) => events.push(event.stage),
      { anthropic: model.client, embeddings },
    );

    expect(report.claims).toHaveLength(1);
    expect(report.claims[0]).toMatchObject({
      id: "C1",
      status: "Verified by source",
      citations: [
        {
          filename: "pilot-results.txt",
          quote: VERIFIED_QUOTE,
          exactMatchVerified: true,
        },
      ],
    });
    expect(report.summary["Verified by source"]).toBe(1);
    expect(report.verifierStats).toEqual({ checked: 1, passed: 1, dropped: 0 });
    expect(report.metrics).toMatchObject({
      inputTokens: 20,
      outputTokens: 10,
      cacheCreationTokens: 4,
      cacheReadTokens: 6,
      totalTokens: 40,
      anthropicCalls: 4,
      embeddingCalls: 2,
      embeddingTexts: 7,
      retrievalRetryCount: 0,
    });
    expect(report.metrics.anthropicCostUsd).toBeCloseTo(0.0002268, 8);
    expect(report.metrics.estimatedCostUsd).toBeCloseTo(0.0002268, 8);
    expect(model.countTokens).toHaveBeenCalledTimes(2);
    expect(model.create).toHaveBeenCalledTimes(2);
    expect(
      (model.create.mock.calls[0][0] as Anthropic.MessageCreateParamsNonStreaming)
        .max_tokens,
    ).toBe(744);

    const extractionPrompt = messageText(model.create.mock.calls[0]);
    const judgePrompt = messageText(model.create.mock.calls[1]);
    expect(extractionPrompt).toContain("MEMO_ONLY_MARKER");
    expect(extractionPrompt).not.toContain(VERIFIED_QUOTE);
    expect(extractionPrompt).not.toContain("UNSELECTED_SOURCE_MARKER");
    expect(judgePrompt).toContain(VERIFIED_QUOTE);
    expect(judgePrompt).not.toContain("MEMO_ONLY_MARKER");
    expect(judgePrompt).not.toContain("UNSELECTED_SOURCE_MARKER");
    expect(embeddings.inputs[0]).toEqual(chunks.map((chunk) => chunk.text));
    expect(embeddings.inputs.slice(1).every((texts) => texts.length === 1)).toBe(true);
    expect(events.at(-1)).toBe("complete");
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).not.toContain("MEMO_ONLY_MARKER");
    expect(logged).not.toContain("pilot-results.txt");
  });

  it.each([
    ["unparseable JSON", "not-json"],
    ["schema-invalid JSON", JSON.stringify({ claims: [] })],
  ])("retries %s exactly once without logging model content", async (_label, invalid) => {
    const model = fakeAnthropic([invalid, extractionJson(), judgeJson()]);
    const embeddings = new FakeEmbeddingClient();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const report = await runSourcePackVerification(packWithChunks(), undefined, {
      anthropic: model.client,
      embeddings,
    });

    expect(report.claims[0].status).toBe("Verified by source");
    expect(model.create).toHaveBeenCalledTimes(3);
    expect(model.countTokens).toHaveBeenCalledTimes(3);
    expect(report.metrics.anthropicCalls).toBe(6);
    expect(report.warnings).toEqual([
      "A source-pack model response failed structured-output validation; retrying once.",
    ]);
    expect(messageText(model.create.mock.calls[1])).toContain("prior response was invalid JSON");
    expect(warn.mock.calls.flat().join(" ")).not.toContain(invalid);
  });

  it("retries extraction when a source sentence only matches after whitespace normalization", async () => {
    const normalizedButNotLiteral = MEMO_CLAIM.replace(
      "reduced review time",
      "reduced\nreview time",
    );
    const model = fakeAnthropic([
      extractionJson(normalizedButNotLiteral),
      extractionJson(),
      judgeJson(),
    ]);
    const embeddings = new FakeEmbeddingClient();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const report = await runSourcePackVerification(packWithChunks(), undefined, {
      anthropic: model.client,
      embeddings,
    });

    expect(report.claims[0].sourceSentence).toBe(MEMO_CLAIM);
    expect(report.claims[0].status).toBe("Verified by source");
    expect(model.create).toHaveBeenCalledTimes(3);
    expect(report.warnings).toEqual([
      "A source-pack model response failed structured-output validation; retrying once.",
    ]);
  });

  it("runs no more than three retrieval attempts and returns specific missing evidence", async () => {
    const missing = (overrides: Record<string, unknown> = {}) =>
      judgeJson({
        verdict: "missing",
        enough_evidence: false,
        explanation: "The bounded candidates do not contain the requested cohort evidence.",
        evidence_request: "Provide the customer-level retention cohort export for Q1 2026.",
        citations: [],
        next_query: "customer retention cohort report",
        ...overrides,
      });
    const model = fakeAnthropic([
      extractionJson(),
      missing(),
      missing({
        alternate_terms: ["logo retention", "customer churn"],
        target_filenames: ["pilot-results.txt", "invented.txt"],
        target_source_ids: ["source-1", "invented-source"],
      }),
      missing(),
    ]);
    const embeddings = new FakeEmbeddingClient();
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const report = await runSourcePackVerification(packWithChunks(), undefined, {
      anthropic: model.client,
      embeddings,
    });

    const claim = report.claims[0];
    expect(claim.status).toBe("Evidence not provided");
    expect(claim.citations).toEqual([]);
    expect(claim.evidenceRequest).toContain(
      `needed to verify this claim: “${MEMO_CLAIM}”`,
    );
    expect(claim.evidenceRequest).toContain(
      "Additional reviewer detail: Provide the customer-level retention cohort export for Q1 2026.",
    );
    expect(claim.retrievalAttempts).toHaveLength(3);
    expect(claim.retrievalAttempts.map(({ strategy }) => strategy)).toEqual([
      "semantic",
      "query_expansion",
      "targeted_source",
    ]);
    expect(claim.retrievalAttempts[2]).toMatchObject({
      alternateTerms: ["logo retention", "customer churn"],
      targetFileNames: ["pilot-results.txt"],
      targetSourceIds: ["source-1"],
    });
    expect(report.metrics.retrievalRetryCount).toBe(2);
    expect(report.metrics.anthropicCalls).toBe(8);
    expect(report.metrics.embeddingCalls).toBe(4);
    expect(model.create).toHaveBeenCalledTimes(4);
  });

  it("refuses a generation when countTokens leaves no budget", async () => {
    const model = fakeAnthropic([extractionJson()], [SOURCE_PACK_TOKEN_BUDGET]);
    const embeddings = new FakeEmbeddingClient();

    const verification = runSourcePackVerification(packWithChunks(), undefined, {
      anthropic: model.client,
      embeddings,
    });
    await expect(verification).rejects.toBeInstanceOf(SourcePackPipelineError);
    await expect(verification).rejects.toMatchObject({
      name: "SourcePackPipelineError",
      stage: "extracting_claims",
    });
    expect(model.countTokens).toHaveBeenCalledTimes(1);
    expect(model.create).not.toHaveBeenCalled();
    expect(embeddings.inputs).toEqual([]);
  });
});
