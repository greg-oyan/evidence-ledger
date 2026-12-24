import { describe, expect, it } from "vitest";
import { downstreamClaims, suggestDependencies } from "../assumptionMap";
import fixture from "../fixtures/sample-audit.json";
import { SAMPLE_DOCUMENT } from "../sample";
import type { LedgerClaim } from "../schemas";

describe("assumption map", () => {
  it("suggests links only when an audited direct passage verifies against the document", () => {
    const claims = fixture.claims as LedgerClaim[];
    const suggestions = suggestDependencies(claims, SAMPLE_DOCUMENT);
    expect(suggestions).toContainEqual({ premise: "c6", dependent: "c1" });
    expect(suggestions).not.toContainEqual({ premise: "c10", dependent: "c12" });
    expect(suggestDependencies(claims, "Different document.")).toEqual([]);
    expect(suggestDependencies(claims, "")).toEqual([]);
  });

  it("walks all downstream branches once without counting the premise or following inbound links", () => {
    expect(downstreamClaims([
      { premise: "D", dependent: "A" },
      { premise: "A", dependent: "B" },
      { premise: "A", dependent: "E" },
      { premise: "B", dependent: "C" },
      { premise: "E", dependent: "C" },
      { premise: "C", dependent: "A" },
    ], "A")).toEqual(new Set(["B", "C", "E"]));
  });
});
