import { describe, expect, it, vi } from "vitest";
import {
  MAX_CANDIDATE_CHUNKS,
  MAX_RETRIEVAL_ATTEMPTS,
  cosineSimilarity,
  rankChunksBySimilarity,
  runBoundedRetrieval,
  type RankedSourceChunk,
} from "../retrieval";
import type { SourceChunk } from "../types";

function chunk(id: string, filename = "metrics.csv", sourceId = "source-1"): SourceChunk {
  return {
    id,
    sourceId,
    filename,
    format: "csv",
    sectionId: "rows-1-10",
    chunkIndex: Number(id.replace(/\D/g, "")) || 0,
    text: `Exact source text for ${id}.`,
    charStart: 0,
    charEnd: 25,
  };
}

function ranked(id: string, score: number, filename?: string): RankedSourceChunk {
  return { chunk: chunk(id, filename), score };
}

describe("cosine similarity candidate ranking", () => {
  it("computes cosine similarity and rejects invalid vectors", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([0, 0], [2, 3])).toBe(0);
    expect(() => cosineSimilarity([1], [1, 2])).toThrow(/equal dimensions/i);
    expect(() => cosineSimilarity([Number.NaN], [1])).toThrow(/finite numbers/i);
  });

  it("applies filename routing, top-K bounds, and deterministic tie breaking", () => {
    const chunks = [
      chunk("chunk-b", "target.csv"),
      chunk("chunk-a", "TARGET.csv"),
      chunk("chunk-c", "other.txt", "source-2"),
    ];
    const embeddings = {
      "chunk-a": [1, 0],
      "chunk-b": [1, 0],
      "chunk-c": [1, 0],
    };

    const result = rankChunksBySimilarity([1, 0], chunks, embeddings, {
      limit: 99,
      targetFileNames: ["target.csv"],
    });

    expect(result.map(({ chunk: value }) => value.id)).toEqual(["chunk-a", "chunk-b"]);
    expect(result).toHaveLength(2);
    expect(result.length).toBeLessThanOrEqual(MAX_CANDIDATE_CHUNKS);
  });
});

describe("bounded agentic retrieval", () => {
  it("stops immediately when evidence is sufficient", async () => {
    const retrieve = vi.fn(async () => [ranked("chunk-1", 0.91)]);
    const assess = vi.fn(async () => ({
      decision: "sufficient" as const,
      reason: "Direct source evidence was found.",
    }));

    const result = await runBoundedRetrieval("Revenue reached $2m.", {
      retrieve,
      assess,
      now: () => 10,
    });

    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(assess).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe("sufficient");
    expect(result.retryCount).toBe(0);
    expect(result.attempts).toMatchObject([
      {
        attempt: 1,
        strategy: "semantic",
        candidateChunkIds: ["chunk-1"],
        scores: [0.91],
        evidenceSufficient: true,
      },
    ]);
  });

  it("stops on an inherently non-verifiable assessment without retrying", async () => {
    const retrieve = vi.fn(async () => []);
    const assess = vi.fn(async () => ({
      decision: "not_independently_verifiable" as const,
      reason: "This is a subjective preference.",
    }));

    const result = await runBoundedRetrieval("This is the best design.", {
      retrieve,
      assess,
    });

    expect(result.stopReason).toBe("not_independently_verifiable");
    expect(result.attempts).toHaveLength(1);
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it("caps retries and candidate context while recording all three strategies", async () => {
    const retrieve = vi.fn(async ({ attempt, limit }) => {
      expect(limit).toBe(MAX_CANDIDATE_CHUNKS);
      return Array.from({ length: MAX_CANDIDATE_CHUNKS + 4 }, (_, index) =>
        ranked(`chunk-${attempt}-${index}`, 1 - index / 100, "metrics.csv"),
      );
    });
    const assess = vi.fn(async ({ attempt }) => ({
      decision: "insufficient" as const,
      reason: `Attempt ${attempt} did not establish the claim.`,
      expandedQuery: "expanded revenue query",
      alternateTerms: ["bookings", "recognized revenue"],
      targetFileNames: ["metrics.csv"],
    }));
    const planTargetedRetrieval = vi.fn(async () => ({
      query: "bookings recognized revenue",
      alternateTerms: ["bookings", "recognized revenue"],
      targetFileNames: ["metrics.csv"],
      targetSourceIds: ["source-1"],
    }));

    const result = await runBoundedRetrieval(
      "Revenue reached $2m.",
      { retrieve, assess, planTargetedRetrieval },
      { maxAttempts: 99, candidateLimit: 99 },
    );

    expect(retrieve).toHaveBeenCalledTimes(MAX_RETRIEVAL_ATTEMPTS);
    expect(assess).toHaveBeenCalledTimes(MAX_RETRIEVAL_ATTEMPTS);
    expect(result.stopReason).toBe("max_attempts");
    expect(result.retryCount).toBe(2);
    expect(result.candidates).toHaveLength(MAX_CANDIDATE_CHUNKS);
    expect(result.attempts.map(({ strategy }) => strategy)).toEqual([
      "semantic",
      "query_expansion",
      "targeted_source",
    ]);
    expect(result.attempts[1].query).toBe("expanded revenue query");
    expect(result.attempts[2]).toMatchObject({
      query: "bookings recognized revenue",
      alternateTerms: ["bookings", "recognized revenue"],
      targetFileNames: ["metrics.csv"],
      targetSourceIds: ["source-1"],
    });
    expect(result.attempts.every(({ candidateChunkIds }) => candidateChunkIds.length <= 8)).toBe(
      true,
    );
  });
});
