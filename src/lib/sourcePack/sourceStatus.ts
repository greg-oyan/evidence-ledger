import type { SourcePackStatus } from "./types";

export type SourceJudgeVerdict =
  | "verified"
  | "partial"
  | "conflict"
  | "missing"
  | "not_independently_verifiable";

export interface SourceStatusInputs {
  judgeVerdict: SourceJudgeVerdict;
  verifiedCitationCount: number;
  claimType?: string;
  inherentlyNotVerifiable?: boolean;
}

const INHERENTLY_UNVERIFIABLE_TYPE =
  /\b(opinion|subjective|prediction|forecast|recommendation)\b/i;

/**
 * The judge supplies a verdict, while this deterministic mapping owns the
 * rendered status. Source-backed statuses require at least one verified quote.
 */
export function deriveSourcePackStatus(inputs: SourceStatusInputs): SourcePackStatus {
  if (
    inputs.inherentlyNotVerifiable === true ||
    (inputs.claimType !== undefined && INHERENTLY_UNVERIFIABLE_TYPE.test(inputs.claimType)) ||
    inputs.judgeVerdict === "not_independently_verifiable"
  ) {
    return "Not independently verifiable";
  }

  if (inputs.judgeVerdict === "missing" || inputs.verifiedCitationCount < 1) {
    return "Evidence not provided";
  }

  if (inputs.judgeVerdict === "verified") return "Verified by source";
  if (inputs.judgeVerdict === "partial") return "Partially verified";
  return "Source conflicts with claim";
}

export interface EvidenceRequestInputs {
  status: SourcePackStatus;
  claimText: string;
  requestedEvidence?: string;
}

const GENERIC_EVIDENCE_REQUEST = /^(?:(?:please\s+)?(?:provide|submit|attach|supply)\s+)?(?:(?:more|additional|supporting|relevant|the)\s+)*(?:evidence|documentation|information|proof|support)(?:\s+(?:for|about|to support)\s+(?:this|the)\s+claim)?[.!?]*$/i;

function meaningfulModelDetail(requestedEvidence: string | undefined): string | undefined {
  const detail = requestedEvidence?.trim();
  if (!detail || detail.length < 24 || GENERIC_EVIDENCE_REQUEST.test(detail)) {
    return undefined;
  }
  return detail;
}

/**
 * Ensures every non-verified result starts with a deterministic, status- and
 * claim-specific request. Model wording may add useful detail, but can never
 * replace that baseline or let a weak generic string bypass it.
 */
export function evidenceRequestForStatus(inputs: EvidenceRequestInputs): string | undefined {
  if (inputs.status === "Verified by source") return undefined;

  const claim = inputs.claimText.trim();
  let baseline: string;
  switch (inputs.status) {
    case "Partially verified":
      baseline = `Provide the complete source document or underlying dataset for the unverified portion of this claim: “${claim}”. Include the applicable date range and calculation method.`;
      break;
    case "Source conflicts with claim":
      baseline = `Provide the authoritative source-of-record, including its date and version, plus a reconciliation explaining why it supersedes the conflicting source for this claim: “${claim}”.`;
      break;
    case "Evidence not provided":
      baseline = `Provide a source-of-record document or underlying dataset containing the facts, dates, and methodology needed to verify this claim: “${claim}”.`;
      break;
    case "Not independently verifiable":
      baseline = `Provide a measurable acceptance criterion, an independent measurement protocol, and dated results that would make this claim testable: “${claim}”.`;
      break;
  }

  const detail = meaningfulModelDetail(inputs.requestedEvidence);
  return detail ? `${baseline} Additional reviewer detail: ${detail}` : baseline;
}
