import {
  AUDIT_TOKEN_BUDGET,
  CHARS_PER_TOKEN_ESTIMATE,
  MAX_TOKENS_PER_PASS,
} from "./config";

// Token counting is documented as an estimate that can differ slightly from
// final billed input usage. Reserve a small buffer so a model call stays under
// the configured cap even when the final count is a little higher.
export const TOKEN_COUNT_SAFETY_MARGIN = 256;

export function estimateAuditInputTokens(documentChars: number): number {
  return Math.ceil(documentChars / CHARS_PER_TOKEN_ESTIMATE) * 7;
}

export function maxOutputTokensWithinBudget({
  tokensUsed,
  countedInputTokens,
  tokenBudget = AUDIT_TOKEN_BUDGET,
  maxOutputTokens = MAX_TOKENS_PER_PASS,
  safetyMargin = TOKEN_COUNT_SAFETY_MARGIN,
}: {
  tokensUsed: number;
  countedInputTokens: number;
  tokenBudget?: number;
  maxOutputTokens?: number;
  safetyMargin?: number;
}): number {
  const available = Math.floor(
    tokenBudget - tokensUsed - countedInputTokens - safetyMargin,
  );
  return Math.max(0, Math.min(maxOutputTokens, available));
}
