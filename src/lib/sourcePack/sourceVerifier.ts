import {
  deriveSourcePackStatus,
  evidenceRequestForStatus,
  type SourceJudgeVerdict,
} from "./sourceStatus";
import type {
  RetrievalAttempt,
  SourceChunk,
  SourceCitation,
  SourcePackClaim,
} from "./types";

/** Metadata on model-proposed citations is deliberately ignored. */
export interface ProposedSourceCitation {
  chunkId: string;
  quote: string;
  sourceId?: string;
  filename?: string;
  pageNumber?: number;
  sectionId?: string;
}

/**
 * M3's final trust layer is deliberately stricter than the M2 same-document
 * verifier: the model-proposed text must occur byte-for-byte as a meaningful
 * substring of the parsed source text. No trimming, whitespace collapsing, or
 * punctuation folding is allowed.
 */
export function isLiteralNonemptySubstring(
  proposedText: string,
  trustedText: string,
): boolean {
  return proposedText.trim().length > 0 && trustedText.includes(proposedText);
}

/**
 * Accepts only quotes present in the referenced parsed chunk. All location
 * metadata is copied from the trusted chunk, never from model output.
 */
export function verifySourceCitations(
  proposedCitations: readonly ProposedSourceCitation[],
  trustedChunks: readonly SourceChunk[],
): SourceCitation[] {
  const chunksById = new Map(trustedChunks.map((chunk) => [chunk.id, chunk]));
  const seen = new Set<string>();
  const verified: SourceCitation[] = [];

  for (const proposed of proposedCitations) {
    const chunk = chunksById.get(proposed.chunkId);
    if (!chunk || !isLiteralNonemptySubstring(proposed.quote, chunk.text)) continue;

    const key = `${chunk.id}\u0000${proposed.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);

    verified.push({
      sourceId: chunk.sourceId,
      chunkId: chunk.id,
      filename: chunk.filename,
      pageNumber: chunk.pageNumber,
      sectionId: chunk.sectionId,
      quote: proposed.quote,
      exactMatchVerified: true,
    });
  }

  return verified;
}

export interface FinalizeSourceClaimInputs {
  id: string;
  claimText: string;
  claimType: string;
  sourceSentence: string;
  inherentlyNotVerifiable?: boolean;
  judgeVerdict: SourceJudgeVerdict;
  judgeExplanation: string;
  proposedCitations: readonly ProposedSourceCitation[];
  trustedChunks: readonly SourceChunk[];
  retrievalAttempts: readonly RetrievalAttempt[];
  evidenceRequest?: string;
}

/**
 * Final trust boundary between probabilistic judgment and reviewer-visible
 * output. Invalid or missing citations downgrade every source-backed verdict.
 */
export function finalizeSourceClaim(inputs: FinalizeSourceClaimInputs): SourcePackClaim {
  const verifiedCitations = verifySourceCitations(
    inputs.proposedCitations,
    inputs.trustedChunks,
  );
  const status = deriveSourcePackStatus({
    judgeVerdict: inputs.judgeVerdict,
    verifiedCitationCount: verifiedCitations.length,
    claimType: inputs.claimType,
    inherentlyNotVerifiable: inputs.inherentlyNotVerifiable,
  });
  const statusUsesSourceCitation =
    status === "Verified by source" ||
    status === "Partially verified" ||
    status === "Source conflicts with claim";

  return {
    id: inputs.id,
    claimText: inputs.claimText,
    claimType: inputs.claimType,
    sourceSentence: inputs.sourceSentence,
    status,
    citations: statusUsesSourceCitation ? verifiedCitations : [],
    retrievalAttempts: inputs.retrievalAttempts.map((attempt) => ({
      ...attempt,
      alternateTerms: attempt.alternateTerms ? [...attempt.alternateTerms] : undefined,
      targetFileNames: attempt.targetFileNames ? [...attempt.targetFileNames] : undefined,
      targetSourceIds: attempt.targetSourceIds ? [...attempt.targetSourceIds] : undefined,
      candidateChunkIds: [...attempt.candidateChunkIds],
      scores: [...attempt.scores],
    })),
    judgeExplanation: inputs.judgeExplanation,
    evidenceRequest: evidenceRequestForStatus({
      status,
      claimText: inputs.claimText,
      requestedEvidence: inputs.evidenceRequest,
    }),
  };
}

/** Backwards-friendly explicit name for callers treating this as a verifier. */
export const finalizeSourceVerification = finalizeSourceClaim;
