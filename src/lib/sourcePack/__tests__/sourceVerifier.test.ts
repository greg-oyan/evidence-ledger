import { describe, expect, it } from "vitest";
import {
  finalizeSourceClaim,
  verifySourceCitations,
  type FinalizeSourceClaimInputs,
} from "../sourceVerifier";
import type { RetrievalAttempt, SourceChunk } from "../types";

const TRUSTED_CHUNK: SourceChunk = {
  id: "source-1:page-4:chunk-0",
  sourceId: "source-1",
  filename: "Q1 operating metrics.pdf",
  format: "pdf",
  pageNumber: 4,
  sectionId: "page-4",
  chunkIndex: 0,
  text: "The measured pilot reduced review time by 18 percent across 240 cases.",
  charStart: 0,
  charEnd: 72,
};

const ATTEMPT: RetrievalAttempt = {
  attempt: 1,
  strategy: "semantic",
  query: "pilot review time reduction",
  alternateTerms: [],
  targetFileNames: [],
  candidateChunkIds: [TRUSTED_CHUNK.id],
  scores: [0.88],
  reason: "Candidate found.",
  evidenceSufficient: true,
  latencyMs: 12,
};

function finalization(
  overrides: Partial<FinalizeSourceClaimInputs> = {},
): FinalizeSourceClaimInputs {
  return {
    id: "claim-1",
    claimText: "The pilot reduced review time by 18 percent.",
    claimType: "Fact assertion",
    sourceSentence: "The pilot reduced review time by 18 percent.",
    judgeVerdict: "verified",
    judgeExplanation: "The measured result directly entails the claim.",
    proposedCitations: [
      {
        chunkId: TRUSTED_CHUNK.id,
        quote: "The measured pilot reduced review time by 18 percent across 240 cases.",
      },
    ],
    trustedChunks: [TRUSTED_CHUNK],
    retrievalAttempts: [ATTEMPT],
    ...overrides,
  };
}

describe("exact source quote verification", () => {
  it("accepts only literal substrings and rejects normalized whitespace, paraphrases, and case changes", () => {
    const citations = verifySourceCitations(
      [
        {
          chunkId: TRUSTED_CHUNK.id,
          quote: "The measured pilot reduced review time by 18 percent across 240 cases.",
        },
        {
          chunkId: TRUSTED_CHUNK.id,
          quote: "The measured pilot reduced review time by 18 percent\nacross 240 cases.",
        },
        {
          chunkId: TRUSTED_CHUNK.id,
          quote: "The pilot made reviews 18 percent faster across 240 cases.",
        },
        {
          chunkId: TRUSTED_CHUNK.id,
          quote: "the measured pilot reduced review time by 18 percent",
        },
      ],
      [TRUSTED_CHUNK],
    );

    expect(citations).toHaveLength(1);
    expect(citations[0].exactMatchVerified).toBe(true);
  });

  it("rejects punctuation folding even when the normalized text would match", () => {
    const punctuatedChunk: SourceChunk = {
      ...TRUSTED_CHUNK,
      id: "source-1:page-4:chunk-punctuation",
      text: "The pilot’s result—an 18 percent reduction—covered 240 cases.",
    };

    expect(
      verifySourceCitations(
        [
          {
            chunkId: punctuatedChunk.id,
            quote: "The pilot's result-an 18 percent reduction-covered 240 cases.",
          },
        ],
        [punctuatedChunk],
      ),
    ).toEqual([]);
    expect(
      verifySourceCitations(
        [{ chunkId: punctuatedChunk.id, quote: punctuatedChunk.text }],
        [punctuatedChunk],
      ),
    ).toHaveLength(1);
  });

  it("rejects empty and whitespace-only proposed quotes", () => {
    expect(
      verifySourceCitations(
        [
          { chunkId: TRUSTED_CHUNK.id, quote: "" },
          { chunkId: TRUSTED_CHUNK.id, quote: " " },
        ],
        [TRUSTED_CHUNK],
      ),
    ).toEqual([]);
  });

  it("uses trusted chunk metadata rather than model-proposed metadata", () => {
    const [citation] = verifySourceCitations(
      [
        {
          chunkId: TRUSTED_CHUNK.id,
          quote: "reduced review time by 18 percent",
          sourceId: "invented-source",
          filename: "invented.pdf",
          pageNumber: 999,
          sectionId: "invented-section",
        },
      ],
      [TRUSTED_CHUNK],
    );

    expect(citation).toMatchObject({
      sourceId: "source-1",
      chunkId: TRUSTED_CHUNK.id,
      filename: "Q1 operating metrics.pdf",
      pageNumber: 4,
      sectionId: "page-4",
      exactMatchVerified: true,
    });
  });

  it("rejects a real quote when its referenced chunk ID is unknown", () => {
    expect(
      verifySourceCitations(
        [{ chunkId: "missing-chunk", quote: TRUSTED_CHUNK.text }],
        [TRUSTED_CHUNK],
      ),
    ).toEqual([]);
  });
});

describe("final source verification trust boundary", () => {
  it("keeps a verified result only when its citation passes", () => {
    const result = finalizeSourceClaim(finalization());
    expect(result.status).toBe("Verified by source");
    expect(result.citations).toHaveLength(1);
    expect(result.evidenceRequest).toBeUndefined();
  });

  it("downgrades a judge's verified verdict when its quote is not in the chunk", () => {
    const result = finalizeSourceClaim(
      finalization({
        proposedCitations: [
          { chunkId: TRUSTED_CHUNK.id, quote: "The pilot saved exactly 400 hours." },
        ],
      }),
    );

    expect(result.status).toBe("Evidence not provided");
    expect(result.citations).toEqual([]);
    expect(result.evidenceRequest).toContain("source-of-record document or underlying dataset");
  });

  it("preserves a verified contradiction citation and a specific reconciliation request", () => {
    const result = finalizeSourceClaim(
      finalization({
        judgeVerdict: "conflict",
        evidenceRequest: "Provide the signed final Q1 metrics report and reconcile its case count.",
      }),
    );

    expect(result.status).toBe("Source conflicts with claim");
    expect(result.citations[0].quote).toContain("240 cases");
    expect(result.evidenceRequest).toContain(
      "Provide the authoritative source-of-record",
    );
    expect(result.evidenceRequest).toContain(result.claimText);
    expect(result.evidenceRequest).toContain(
      "Additional reviewer detail: Provide the signed final Q1 metrics report and reconcile its case count.",
    );
  });

  it("keeps partial evidence and generates a request for the unresolved scope", () => {
    const result = finalizeSourceClaim(finalization({ judgeVerdict: "partial" }));
    expect(result.status).toBe("Partially verified");
    expect(result.citations).toHaveLength(1);
    expect(result.evidenceRequest).toContain("unverified portion");
  });

  it("renders no citation for inherently non-verifiable opinion content", () => {
    const result = finalizeSourceClaim(
      finalization({ claimType: "Opinion", judgeVerdict: "verified" }),
    );
    expect(result.status).toBe("Not independently verifiable");
    expect(result.citations).toEqual([]);
    expect(result.evidenceRequest).toContain("measurement protocol");
  });
});
