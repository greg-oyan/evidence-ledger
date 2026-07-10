import { describe, expect, it } from "vitest";
import { deriveSourcePackStatus, evidenceRequestForStatus } from "../sourceStatus";

describe("deterministic source-pack status mapping", () => {
  it.each([
    ["verified", 1, "Verified by source"],
    ["partial", 1, "Partially verified"],
    ["conflict", 1, "Source conflicts with claim"],
    ["missing", 0, "Evidence not provided"],
    ["not_independently_verifiable", 0, "Not independently verifiable"],
  ] as const)("maps %s to %s", (judgeVerdict, verifiedCitationCount, expected) => {
    expect(deriveSourcePackStatus({ judgeVerdict, verifiedCitationCount })).toBe(expected);
  });

  it.each(["verified", "partial", "conflict"] as const)(
    "downgrades %s when no citation passes exact verification",
    (judgeVerdict) => {
      expect(deriveSourcePackStatus({ judgeVerdict, verifiedCitationCount: 0 })).toBe(
        "Evidence not provided",
      );
    },
  );

  it("routes opinions, recommendations, subjective judgments, predictions, and forecasts deterministically", () => {
    for (const claimType of [
      "Opinion",
      "Recommendation",
      "Subjective judgment",
      "Prediction",
      "Forecast",
    ]) {
      expect(
        deriveSourcePackStatus({
          judgeVerdict: "verified",
          verifiedCitationCount: 2,
          claimType,
        }),
      ).toBe("Not independently verifiable");
    }
  });
});

describe("evidence requests", () => {
  it("combines useful judge detail with the deterministic claim-specific baseline", () => {
    const request = evidenceRequestForStatus({
      status: "Partially verified",
      claimText: "Retention is 98% across all customers.",
      requestedEvidence: " Provide the full customer-level retention export for Q1 2026. ",
    });
    expect(request).toContain("unverified portion");
    expect(request).toContain("Retention is 98% across all customers.");
    expect(request).toContain(
      "Additional reviewer detail: Provide the full customer-level retention export for Q1 2026.",
    );
  });

  it.each(["x", "Provide evidence.", "Additional documentation"])(
    "does not let weak model text bypass the deterministic request: %s",
    (requestedEvidence) => {
      const request = evidenceRequestForStatus({
        status: "Evidence not provided",
        claimText: "The rollout will save 400 hours per month.",
        requestedEvidence,
      });
      expect(request).toContain("source-of-record document or underlying dataset");
      expect(request).toContain("The rollout will save 400 hours per month.");
      expect(request).not.toContain("Additional reviewer detail:");
    },
  );

  it.each([
    "Partially verified",
    "Source conflicts with claim",
    "Evidence not provided",
    "Not independently verifiable",
  ] as const)("generates a claim-specific fallback for %s", (status) => {
    const request = evidenceRequestForStatus({
      status,
      claimText: "The rollout will save 400 hours per month.",
    });
    expect(request).toContain("The rollout will save 400 hours per month.");
    expect(request?.length).toBeGreaterThan(80);
  });

  it("does not attach an evidence request to a verified claim", () => {
    expect(
      evidenceRequestForStatus({
        status: "Verified by source",
        claimText: "Revenue was $2m.",
        requestedEvidence: "This must be discarded.",
      }),
    ).toBeUndefined();
  });
});
