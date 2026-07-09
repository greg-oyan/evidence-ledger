import { describe, expect, it } from "vitest";
import { normalizeForMatch, verifyCitation } from "../verifier";

const DOC = `MERIDIAN ANALYTICS - MEMO

Summary

We have 38 paying customers and annual recurring revenue of $555,000.
Of the 24 structured pilots we ran over the last twelve months, 17 converted
to paid contracts. Customer acquisition cost has held steady at $1,900 over
the past year. The team said “we hired deliberately” — and it shows…
`;

describe("verifyCitation: exact match", () => {
  it("accepts a citation copied verbatim", () => {
    expect(
      verifyCitation("We have 38 paying customers and annual recurring revenue of $555,000.", DOC),
    ).toBe(true);
  });

  it("accepts a multi-sentence verbatim span", () => {
    expect(
      verifyCitation(
        "Customer acquisition cost has held steady at $1,900 over the past year.",
        DOC,
      ),
    ).toBe(true);
  });

  it("rejects an empty or whitespace-only citation", () => {
    expect(verifyCitation("", DOC)).toBe(false);
    expect(verifyCitation("   \n\t ", DOC)).toBe(false);
  });

  it("is case-sensitive", () => {
    expect(verifyCitation("we have 38 paying customers", DOC)).toBe(false);
  });
});

describe("verifyCitation: whitespace differences", () => {
  it("accepts a citation whose line breaks differ from the document", () => {
    expect(
      verifyCitation(
        "Of the 24 structured pilots we ran over the last twelve months, 17 converted to paid contracts.",
        DOC,
      ),
    ).toBe(true);
  });

  it("accepts collapsed runs of spaces and tabs", () => {
    expect(verifyCitation("We have 38   paying\tcustomers", DOC)).toBe(true);
  });

  it("accepts leading/trailing whitespace on the citation", () => {
    expect(verifyCitation("  We have 38 paying customers  \n", DOC)).toBe(true);
  });

  it("accepts non-breaking spaces in place of spaces", () => {
    expect(verifyCitation("We have 38 paying customers", DOC)).toBe(true);
  });
});

describe("verifyCitation: paraphrase must fail", () => {
  it("rejects a faithful paraphrase", () => {
    expect(verifyCitation("The company has 38 customers who pay for the product", DOC)).toBe(
      false,
    );
  });

  it("rejects a reworded figure", () => {
    expect(verifyCitation("CAC has remained stable at about $1,900", DOC)).toBe(false);
  });
});

describe("verifyCitation: partial overlap must fail", () => {
  it("rejects a citation that extends beyond the document text", () => {
    expect(
      verifyCitation("We have 38 paying customers and a 96% retention rate.", DOC),
    ).toBe(false);
  });

  it("rejects a citation stitched from two non-adjacent spans", () => {
    expect(verifyCitation("We have 38 paying customers, 17 converted to paid contracts", DOC)).toBe(
      false,
    );
  });

  it("rejects a single changed word inside an otherwise verbatim quote", () => {
    expect(verifyCitation("We have 39 paying customers and annual recurring revenue", DOC)).toBe(
      false,
    );
  });
});

describe("verifyCitation: unicode punctuation policy", () => {
  // Policy: common typographic variants (curly quotes, dash family, ellipsis)
  // are folded to ASCII on both sides, so they match across variants.
  it("accepts straight quotes for the document's curly quotes", () => {
    expect(verifyCitation('The team said "we hired deliberately"', DOC)).toBe(true);
  });

  it("accepts a hyphen for the document's em dash", () => {
    expect(verifyCitation('said “we hired deliberately” - and it shows', DOC)).toBe(true);
  });

  it("accepts three dots for the document's ellipsis character", () => {
    expect(verifyCitation("and it shows...", DOC)).toBe(true);
  });

  it("accepts curly quotes in the citation when the document has straight quotes", () => {
    const straightDoc = 'He called it "done" today.';
    expect(verifyCitation("He called it “done” today.", straightDoc)).toBe(true);
  });

  it("still rejects paraphrase even with punctuation folding", () => {
    expect(verifyCitation('The team said "we hired with care"', DOC)).toBe(false);
  });
});

describe("normalizeForMatch", () => {
  it("collapses whitespace runs and trims", () => {
    expect(normalizeForMatch("  a\n\n b\t c ")).toBe("a b c");
  });

  it("folds the dash family to a hyphen", () => {
    expect(normalizeForMatch("a – b — c − d")).toBe("a - b - c - d");
  });
});
