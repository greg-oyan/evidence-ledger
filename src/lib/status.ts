import type {
  ClaimType,
  DerivedStatus,
  EvidencePresent,
  SupportDirectness,
} from "./schemas";

export interface StatusInputs {
  claimType: ClaimType;
  contradicted: boolean;
  evidencePresent: EvidencePresent;
  supportDirectness: SupportDirectness;
}

// Deterministic mapping from scored rubric fields to a derived status.
// The model never picks the status; this function is the only place a
// status is assigned. Precedence, highest first:
//   1. Opinions are not scoreable, regardless of other fields.
//   2. A verified contradiction outranks support quality.
//   3. No qualifying evidence across all three search passes => documented absence.
//   4. Direct evidence => Supported.
//   5. Anything else (partial evidence, or adjacent/no directness) =>
//      Weakly supported.
export function deriveStatus(inputs: StatusInputs): DerivedStatus {
  if (inputs.claimType === "Opinion") return "Opinion (not scoreable)";
  if (inputs.contradicted) return "Contradicted";
  if (inputs.evidencePresent === "none") return "No support found";
  if (inputs.evidencePresent === "yes" && inputs.supportDirectness === "direct") {
    return "Supported";
  }
  return "Weakly supported";
}
