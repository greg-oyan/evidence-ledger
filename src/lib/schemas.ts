import { z } from "zod";

// ---------------------------------------------------------------------------
// Shared enums
// ---------------------------------------------------------------------------

export const CLAIM_TYPES = [
  "Fact assertion",
  "Quantified benefit",
  "Forecast",
  "Causal claim",
  "Assumption",
  "Recommendation",
  "Opinion",
] as const;
export const ClaimTypeSchema = z.enum(CLAIM_TYPES);
export type ClaimType = z.infer<typeof ClaimTypeSchema>;

export const EvidencePresentSchema = z.enum(["yes", "partial", "none"]);
export type EvidencePresent = z.infer<typeof EvidencePresentSchema>;

export const SupportDirectnessSchema = z.enum(["direct", "adjacent", "no"]);
export type SupportDirectness = z.infer<typeof SupportDirectnessSchema>;

export const AssumptionsSchema = z.enum(["stated", "implied", "absent"]);
export type Assumptions = z.infer<typeof AssumptionsSchema>;

export const DecisionImpactSchema = z.enum(["high", "medium", "low"]);
export type DecisionImpact = z.infer<typeof DecisionImpactSchema>;

// Exact rendered wording for a documented absence. Locked by PLAN.md.
export const ABSENCE_STATEMENT = "No supporting passage found in 3 passes.";

export const DERIVED_STATUSES = [
  "Supported",
  "Weakly supported",
  "No support found",
  "Contradicted",
  "Opinion (not scoreable)",
] as const;
export type DerivedStatus = (typeof DERIVED_STATUSES)[number];

// ---------------------------------------------------------------------------
// Pass output schemas (model responses are validated against these)
// ---------------------------------------------------------------------------

export const ExtractOutputSchema = z.object({
  claims: z
    .array(
      z.object({
        id: z.string().min(1),
        claim: z.string().min(1),
        source_sentence: z.string().min(1),
      }),
    )
    .min(1),
});
export type ExtractOutput = z.infer<typeof ExtractOutputSchema>;

export const ClassifyOutputSchema = z.object({
  classifications: z.array(
    z.object({
      id: z.string().min(1),
      type: ClaimTypeSchema,
    }),
  ),
});
export type ClassifyOutput = z.infer<typeof ClassifyOutputSchema>;

export const SupportOutputSchema = z.object({
  results: z.array(
    z.object({
      id: z.string().min(1),
      passages: z.array(z.string()),
    }),
  ),
});
export type SupportOutput = z.infer<typeof SupportOutputSchema>;

export const JudgeOutputSchema = z.object({
  scores: z.array(
    z.object({
      id: z.string().min(1),
      evidence_present: EvidencePresentSchema,
      support_directness: SupportDirectnessSchema,
      quantified: z.boolean(),
      forecast_dependent: z.boolean(),
      assumptions: AssumptionsSchema,
      decision_impact: DecisionImpactSchema,
      decision_impact_reason: z.string().min(1),
      justification: z.string().min(1),
    }),
  ),
  contradictions: z.array(
    z.object({
      claim_ids: z.array(z.string().min(1)).min(1),
      passage_a: z.string().min(1),
      passage_b: z.string().min(1),
      explanation: z.string().min(1),
    }),
  ),
});
export type JudgeOutput = z.infer<typeof JudgeOutputSchema>;

export const ReportOutputSchema = z.object({
  ranked_ids: z.array(z.string().min(1)),
  reviewer_questions: z.array(
    z.object({
      id: z.string().min(1),
      question: z.string().min(1),
    }),
  ),
  fragility_summary: z.string().min(1),
});
export type ReportOutput = z.infer<typeof ReportOutputSchema>;

// ---------------------------------------------------------------------------
// Final ledger shape returned to the client
// ---------------------------------------------------------------------------

export interface ClaimRubric {
  evidencePresent: EvidencePresent;
  supportDirectness: SupportDirectness;
  quantified: boolean;
  forecastDependent: boolean;
  assumptions: Assumptions;
  contradicted: boolean;
  decisionImpact: DecisionImpact;
  decisionImpactReason: string;
  justification: string;
}

export interface ContradictionDetail {
  passageA: string;
  passageB: string;
  explanation: string;
}

export interface LedgerClaim {
  id: string;
  text: string;
  type: ClaimType;
  status: DerivedStatus;
  sourceSentence: string;
  supportPassages: string[]; // verified citations only
  absence: boolean; // true => render ABSENCE_STATEMENT
  rubric: ClaimRubric;
  contradiction?: ContradictionDetail;
  reviewerQuestion?: string;
}

export interface AuditUsage {
  inputTokens: number; // uncached input tokens, billed at the base rate
  cacheCreationTokens: number; // billed at 1.25x base
  cacheReadTokens: number; // billed at 0.1x base
  outputTokens: number;
  totalTokens: number; // sum of all four buckets; compared against the budget
  estimatedCostUsd: number;
}

export interface LedgerReport {
  rubricVersion: string;
  fragilitySummary: string;
  claims: LedgerClaim[]; // ranked by decision impact (report pass order)
  verifierStats: {
    checked: number;
    passed: number;
    failedFirstAttempt: number;
    recoveredOnRetry: number;
    droppedAfterRetry: number;
  };
  warnings: string[];
  elapsedMs: number;
  usage: AuditUsage;
}

// Streaming protocol: newline-delimited JSON events from /api/audit.
export type AuditEvent =
  | { type: "pass"; pass: number; name: string; state: "start" | "done" }
  | { type: "retry" }
  | { type: "result"; report: LedgerReport }
  | { type: "error"; message: string; canRetryPayment?: boolean };
