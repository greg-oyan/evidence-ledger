import { describe, expect, it, vi } from "vitest";
import { AUDIT_TOKEN_BUDGET, MODEL } from "../config";
import { BudgetExceededError, resolveClaimStatus, runAudit } from "../pipeline";
import { SAMPLE_DOCUMENT } from "../sample";
import { verifyCitation } from "../verifier";

const { countTokens, create } = vi.hoisted(() => ({
  countTokens: vi.fn<(input: { model: string }) => Promise<{ input_tokens: number }>>(
    async () => ({ input_tokens: 10 }),
  ),
  create: vi.fn(),
}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { countTokens, create };
  },
}));

const demoClaim = "Our net revenue retention is 124%.";
const adjacentPassage = "Because customers embed Meridian reports into their weekly operating routines, the product becomes the system of record for how the business is discussed, and expansion into adjacent departments follows naturally.";
const inputs = {
  claimType: "Fact assertion",
  contradicted: false,
  quantified: true,
  evidencePresent: "partial",
  supportDirectness: "adjacent",
  verifiedPassageCount: 1,
} as const;

describe("resolveClaimStatus", () => {
  it("does not count related passages as support for the demo's 124% retention claim", () => {
    expect(verifyCitation(demoClaim, SAMPLE_DOCUMENT)).toBe(true);
    expect(verifyCitation(adjacentPassage, SAMPLE_DOCUMENT)).toBe(true);
    expect(resolveClaimStatus(inputs)).toEqual({
      evidencePresent: "none",
      status: "No support found",
      absence: true,
    });
  });

  it("also rejects non-direct evidence marked 'no'", () => {
    expect(resolveClaimStatus({ ...inputs, supportDirectness: "no" }).status).toBe("No support found");
  });

  it("preserves weak support for non-quantified claims", () => {
    expect(resolveClaimStatus({ ...inputs, quantified: false })).toEqual({
      evidencePresent: "partial",
      status: "Weakly supported",
      absence: false,
    });
  });

  it("preserves direct support but never credits zero verified passages", () => {
    const direct = { ...inputs, evidencePresent: "yes", supportDirectness: "direct" } as const;
    expect(resolveClaimStatus(direct).status).toBe("Supported");
    expect(resolveClaimStatus({ ...direct, verifiedPassageCount: 0 }).status).toBe("No support found");
  });

  it("preserves opinion and contradiction precedence", () => {
    expect(resolveClaimStatus({ ...inputs, claimType: "Opinion", contradicted: true })).toMatchObject({
      status: "Opinion (not scoreable)",
      absence: false,
    });
    expect(resolveClaimStatus({ ...inputs, contradicted: true })).toMatchObject({
      status: "Contradicted",
      absence: false,
    });
  });
});

describe("runAudit with verified adjacent evidence", () => {
  it("stops before a model call when a previous attempt used the remaining budget", async () => {
    stubAudit();
    await expect(runAudit(SAMPLE_DOCUMENT, () => {}, undefined, { tokensUsed: AUDIT_TOKEN_BUDGET }))
      .rejects.toBeInstanceOf(BudgetExceededError);
    expect(countTokens).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  function stubAudit(sectionSweepFails = false) {
    countTokens.mockClear();
    create.mockReset();
    const noPassages = { results: [{ id: "c2", passages: [] }] };
    const output = [
      { claims: [{ id: "c2", claim: demoClaim, source_sentence: demoClaim }] },
      { classifications: [{ id: "c2", type: "Fact assertion" }] },
      { results: [{ id: "c2", passages: [adjacentPassage] }] },
      noPassages,
      noPassages,
      { scores: [{
        id: "c2",
        evidence_present: "partial",
        support_directness: "adjacent",
        quantified: true,
        forecast_dependent: false,
        assumptions: "implied",
        decision_impact: "high",
        decision_impact_reason: "Retention informs the decision.",
        justification: "The passage does not establish the percentage.",
      }], contradictions: [] },
      {
        ranked_ids: ["c2"],
        reviewer_questions: [{ id: "c2", question: "Can you share the retention calculation?" }],
        fragility_summary: "The retention calculation was not shown.",
      },
    ];
    create.mockImplementation(async ({ messages }) => {
      const instruction = messages[0].content[1].text;
      const pass = Number(/^PASS (\d)/.exec(instruction)?.[1]);
      if (pass === 5 && sectionSweepFails) throw new Error("Test section sweep failure");
      if (pass === 5) expect(instruction).toContain(demoClaim);
      return {
        content: [{ type: "text", text: JSON.stringify(output[pass - 1]) }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 10 },
      };
    });
  }

  it("runs all three searches before reporting the demo claim's documented absence", async () => {
    stubAudit();
    const report = await runAudit(SAMPLE_DOCUMENT, () => {});
    const attemptedPasses = create.mock.calls.map(([{ messages }]) => messages[0].content[1].text.slice(0, 6));
    expect(attemptedPasses).toEqual(["PASS 1", "PASS 2", "PASS 3", "PASS 4", "PASS 5", "PASS 6", "PASS 7"]);
    expect(report.claims[0]).toMatchObject({
      id: "c2",
      status: "No support found",
      absence: true,
      supportPassages: [],
      rubric: { evidencePresent: "none", supportDirectness: "adjacent", quantified: true },
    });
    expect(create.mock.calls.every(([request]) => request.model === MODEL)).toBe(true);
  });

  it("does not publish an absence when the required section sweep fails", async () => {
    stubAudit(true);
    await expect(runAudit(SAMPLE_DOCUMENT, () => {})).rejects.toMatchObject({ pass: 5 });
  });

  it("uses the comparison model for both token counts and completion, and prices its actual usage", async () => {
    stubAudit();
    const comparisonModel = { id: "comparison-test", inputPricePerMtok: 1, outputPricePerMtok: 2 };
    const report = await runAudit(SAMPLE_DOCUMENT, () => {}, comparisonModel);
    expect(countTokens.mock.calls.map(([request]) => request.model)).toEqual(Array(7).fill(comparisonModel.id));
    expect(create.mock.calls.map(([request]) => request.model)).toEqual(Array(7).fill(comparisonModel.id));
    expect(report.usage).toMatchObject({ totalTokens: 140, estimatedCostUsd: 210 / 1_000_000 });
  });
});
