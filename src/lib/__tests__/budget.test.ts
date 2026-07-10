import { describe, expect, it } from "vitest";
import {
  estimateAuditInputTokens,
  maxOutputTokensWithinBudget,
} from "../budget";

describe("estimateAuditInputTokens", () => {
  it("estimates the document across all seven passes", () => {
    expect(estimateAuditInputTokens(3_500)).toBe(7_000);
  });
});

describe("maxOutputTokensWithinBudget", () => {
  it("keeps the normal per-pass output ceiling when the budget has room", () => {
    expect(
      maxOutputTokensWithinBudget({
        tokensUsed: 1_000,
        countedInputTokens: 2_000,
        tokenBudget: 30_000,
        maxOutputTokens: 16_000,
        safetyMargin: 256,
      }),
    ).toBe(16_000);
  });

  it("shrinks max output before the call so total authorized usage stays capped", () => {
    expect(
      maxOutputTokensWithinBudget({
        tokensUsed: 5_000,
        countedInputTokens: 2_000,
        tokenBudget: 10_000,
        maxOutputTokens: 16_000,
        safetyMargin: 256,
      }),
    ).toBe(2_744);
  });

  it("blocks the call when input plus the safety margin exhausts the budget", () => {
    expect(
      maxOutputTokensWithinBudget({
        tokensUsed: 8_000,
        countedInputTokens: 2_000,
        tokenBudget: 10_000,
        safetyMargin: 256,
      }),
    ).toBe(0);
  });
});
