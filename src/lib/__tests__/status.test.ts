import { describe, expect, it } from "vitest";
import { CLAIM_TYPES, DERIVED_STATUSES } from "../schemas";
import { deriveStatus } from "../status";

describe("deriveStatus precedence", () => {
  it("opinions are never scoreable, regardless of other fields", () => {
    expect(
      deriveStatus({
        claimType: "Opinion",
        contradicted: true,
        evidencePresent: "none",
        supportDirectness: "no",
      }),
    ).toBe("Opinion (not scoreable)");
    expect(
      deriveStatus({
        claimType: "Opinion",
        contradicted: false,
        evidencePresent: "yes",
        supportDirectness: "direct",
      }),
    ).toBe("Opinion (not scoreable)");
  });

  it("a contradiction outranks support quality", () => {
    expect(
      deriveStatus({
        claimType: "Fact assertion",
        contradicted: true,
        evidencePresent: "yes",
        supportDirectness: "direct",
      }),
    ).toBe("Contradicted");
  });

  it("no evidence across three passes yields the absence status", () => {
    expect(
      deriveStatus({
        claimType: "Quantified benefit",
        contradicted: false,
        evidencePresent: "none",
        supportDirectness: "no",
      }),
    ).toBe("No support found");
  });

  it("direct evidence yields Supported", () => {
    expect(
      deriveStatus({
        claimType: "Fact assertion",
        contradicted: false,
        evidencePresent: "yes",
        supportDirectness: "direct",
      }),
    ).toBe("Supported");
  });

  it("partial evidence yields Weakly supported even when direct", () => {
    expect(
      deriveStatus({
        claimType: "Causal claim",
        contradicted: false,
        evidencePresent: "partial",
        supportDirectness: "direct",
      }),
    ).toBe("Weakly supported");
  });

  it("adjacent-only support yields Weakly supported even with evidence present", () => {
    expect(
      deriveStatus({
        claimType: "Forecast",
        contradicted: false,
        evidencePresent: "yes",
        supportDirectness: "adjacent",
      }),
    ).toBe("Weakly supported");
  });
});

describe("deriveStatus totality and vocabulary", () => {
  it("maps every input combination to one of the five allowed statuses", () => {
    for (const claimType of CLAIM_TYPES) {
      for (const contradicted of [true, false]) {
        for (const evidencePresent of ["yes", "partial", "none"] as const) {
          for (const supportDirectness of ["direct", "adjacent", "no"] as const) {
            const status = deriveStatus({
              claimType,
              contradicted,
              evidencePresent,
              supportDirectness,
            });
            expect(DERIVED_STATUSES).toContain(status);
          }
        }
      }
    }
  });

  it('never emits the forbidden words "unsupported", "false", or "lie"', () => {
    for (const status of DERIVED_STATUSES) {
      const lower = status.toLowerCase();
      expect(lower).not.toContain("unsupported");
      expect(lower).not.toContain("false");
      expect(/\blie\b/.test(lower)).toBe(false);
    }
  });
});
