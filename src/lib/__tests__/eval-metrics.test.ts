import { describe, expect, it } from "vitest";
import { loadCorpus, type EvalKey } from "../../../eval/corpus";
import { parseResults } from "../../../eval/results";
import { scoreRun, summarizeRuns } from "../../../eval/scoring";
import { verifyCitation } from "../verifier";

const key: EvalKey = {
  status: "approved",
  supported: [{ id: "existing", quote: "A register is available." }],
  unsupported: [
    { id: "missing", quote: "The register is complete." },
    { id: "flagged", quote: "The register is current." },
    { id: "weak", quote: "The register is error-free." },
  ],
  contradictions: [],
};

const report = {
  usage: {
    inputTokens: 8,
    outputTokens: 2,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 10,
    estimatedCostUsd: 0.01,
  },
  elapsedMs: 250,
  claims: [
    { id: "c1", sourceSentence: "A register is available.", status: "No support found" },
    { id: "c2", sourceSentence: "The register is current.", status: "No support found" },
    { id: "c3", sourceSentence: "The register is error-free.", status: "Weakly supported" },
    { id: "c4", sourceSentence: "An unkeyed claim.", status: "No support found" },
  ],
} satisfies Parameters<typeof scoreRun>[3];
const first = scoreRun("sample", 1, key, report);
const withoutFalseFlag = {
  ...report,
  claims: report.claims.slice(1),
};

describe("evaluation metrics", () => {
  it("scores key-matched flags, extraction misses, and usage across runs", () => {
    const summary = summarizeRuns([first, scoreRun("sample", 2, key, withoutFalseFlag)]);
    expect(summary).toMatchObject({
      documentsEvaluated: 1,
      precision: 2 / 3,
      recall: 1 / 3,
      falseFlags: 1,
      costUsd: { mean: 0.01, total: 0.02 },
      tokens: { mean: 10, total: 20 },
      seconds: { mean: 0.25, total: 0.5 },
    });
  });

  it("reports all-runs and pairwise status agreement, counting intermittent extraction", () => {
    const runs = Array.from({ length: 5 }, (_, i) =>
      scoreRun("sample", i + 1, key, i === 4 ? withoutFalseFlag : report),
    );
    const summary = summarizeRuns([...runs, scoreRun("other sample", 1, key, report)]);
    expect(summary.documentsEvaluated).toBe(2);
    expect(summary.allRunAgreement).toBe(2 / 3);
    expect(summary.pairwiseAgreement).toBe(26 / 30);
  });

  it("identifies false flags and both extracted and unextracted misses", () => {
    expect(first.misses).toEqual([
      { kind: "false_flag", keyId: "existing", claimId: "c1", quote: key.supported[0].quote, actualStatus: "No support found", document: "sample", run: 1 },
      { kind: "missed_unsupported", keyId: "missing", claimId: null, quote: key.unsupported[0].quote, actualStatus: "Not extracted", document: "sample", run: 1 },
      { kind: "missed_unsupported", keyId: "weak", claimId: "c3", quote: key.unsupported[2].quote, actualStatus: "Weakly supported", document: "sample", run: 1 },
    ]);
  });

  it("leaves undefined rates unmeasured and does not drop misses when no claims are extracted", () => {
    expect(summarizeRuns([])).toMatchObject({
      documentsEvaluated: 0,
      precision: null,
      recall: null,
      allRunAgreement: null,
      pairwiseAgreement: null,
      costUsd: { mean: null, total: 0 },
      misses: [],
    });
    const empty = scoreRun("sample", 1, key, { ...report, claims: [] });
    expect(summarizeRuns([empty])).toMatchObject({
      precision: null,
      recall: 0,
      allRunAgreement: null,
      pairwiseAgreement: null,
    });
    expect(empty.misses).toHaveLength(3);
  });
});

it("skips pending corpus keys by default and treats the pre-existing key as approved", () => {
  const approved = loadCorpus("eval");
  const all = loadCorpus("eval", true);
  expect(approved.errors).toEqual([]);
  expect(all.errors).toEqual([]);
  expect(approved.documents.some(({ name, key }) => name === "sample-memo" && key.status === "approved")).toBe(true);
  expect(approved.documents.every(({ key }) => key.status === "approved")).toBe(true);
  expect(all.documents.some(({ key }) => key.status === "pending_greg_approval")).toBe(true);
});

it("keeps approved and drafted answer-key excerpts traceable to their documents", () => {
  const { documents } = loadCorpus("eval", true);
  expect(documents.length).toBeGreaterThanOrEqual(30);
  for (const { name, document, key } of documents) {
    const quotes = [
      ...key.supported.map(({ quote }) => quote),
      ...key.unsupported.map(({ quote }) => quote),
      ...key.contradictions.flatMap(({ quoteA, quoteB }) => [quoteA, quoteB]),
    ];
    for (const quote of quotes) expect(verifyCitation(quote, document), name).toBe(true);
  }
});

it("validates completed, empty and corrupt result artifacts", () => {
  const artifact = {
    version: 1,
    metrics: {
      timestamp: "2020-01-01T00:00:00.000Z",
      model: "unit-test",
      runs: [first],
      summary: summarizeRuns([first]),
    },
  };
  expect(parseResults(JSON.stringify(artifact))).toEqual(artifact);
  expect(parseResults('{"version":1}')).toEqual({ version: 1 });
  expect(() => parseResults('{"version":2}')).toThrow();
});
