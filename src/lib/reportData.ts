import { z } from "zod";
import {
  AssumptionsSchema,
  ClaimTypeSchema,
  DecisionImpactSchema,
  DERIVED_STATUSES,
  EvidencePresentSchema,
  SupportDirectnessSchema,
  type ClaimRubric,
  type LedgerReport,
} from "./schemas";

export type AuditReport = LedgerReport;

export function formatRubricScore(rubric: ClaimRubric): string {
  return [
    `Evidence: ${rubric.evidencePresent}`,
    `Directness: ${rubric.supportDirectness}`,
    `Quantified: ${rubric.quantified ? "yes" : "no"}`,
    `Forecast-dependent: ${rubric.forecastDependent ? "yes" : "no"}`,
    `Assumptions: ${rubric.assumptions}`,
    `Contradicted: ${rubric.contradicted ? "yes" : "no"}`,
    `Decision impact: ${rubric.decisionImpact}`,
  ].join("; ");
}

const reportSchema = z.object({
  rubricVersion: z.string(),
  fragilitySummary: z.string(),
  claims: z.array(z.object({
    id: z.string().min(1),
    text: z.string().min(1),
    type: ClaimTypeSchema,
    status: z.enum(DERIVED_STATUSES),
    sourceSentence: z.string(),
    supportPassages: z.array(z.string()),
    absence: z.boolean(),
    rubric: z.object({
      evidencePresent: EvidencePresentSchema,
      supportDirectness: SupportDirectnessSchema,
      quantified: z.boolean(),
      forecastDependent: z.boolean(),
      assumptions: AssumptionsSchema,
      contradicted: z.boolean(),
      decisionImpact: DecisionImpactSchema,
      decisionImpactReason: z.string(),
      justification: z.string(),
    }),
    contradiction: z.object({ passageA: z.string(), passageB: z.string(), explanation: z.string() }).optional(),
    reviewerQuestion: z.string().optional(),
  })),
  verifierStats: z.object({
    checked: z.number(),
    passed: z.number(),
    failedFirstAttempt: z.number(),
    recoveredOnRetry: z.number(),
    droppedAfterRetry: z.number(),
  }),
  warnings: z.array(z.string()),
  elapsedMs: z.number(),
  usage: z.object({
    inputTokens: z.number(),
    cacheCreationTokens: z.number(),
    cacheReadTokens: z.number(),
    outputTokens: z.number(),
    totalTokens: z.number(),
    estimatedCostUsd: z.number(),
  }),
});

export function parseExportedReport(json: string): AuditReport | null {
  try {
    const result = reportSchema.safeParse(JSON.parse(json));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
