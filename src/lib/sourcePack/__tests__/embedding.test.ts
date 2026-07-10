import { describe, expect, it } from "vitest";
import { EMBEDDING_ESTIMATED_COST_PER_CALL_USD } from "../../config";
import { EmbeddingError, normalizeEmbeddingOutput } from "../embedding";

describe("normalizeEmbeddingOutput", () => {
  it("keeps the default embedding cost estimate finite", () => {
    expect(Number.isFinite(EMBEDDING_ESTIMATED_COST_PER_CALL_USD)).toBe(true);
    expect(EMBEDDING_ESTIMATED_COST_PER_CALL_USD).toBeGreaterThanOrEqual(0);
  });

  it("normalizes one vector per input", () => {
    const vectors = normalizeEmbeddingOutput(
      [
        [3, 4],
        [0, 2],
      ],
      2,
    );
    expect(vectors[0]).toEqual([0.6, 0.8]);
    expect(vectors[1]).toEqual([0, 1]);
  });

  it("mean-pools token vectors when a provider does not pool", () => {
    const vectors = normalizeEmbeddingOutput([[[1, 0], [1, 0]]], 1);
    expect(vectors).toEqual([[1, 0]]);
  });

  it("rejects malformed dimensions and batch sizes", () => {
    expect(() => normalizeEmbeddingOutput([[1, 2]], 2)).toThrow(EmbeddingError);
    expect(() => normalizeEmbeddingOutput([[[1, 2], [1]]], 1)).toThrow(EmbeddingError);
  });
});
