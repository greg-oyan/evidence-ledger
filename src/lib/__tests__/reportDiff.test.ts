import { describe, expect, it } from "vitest";
import fixture from "../fixtures/sample-audit.json";
import { parseExportedReport, type AuditReport } from "../reportData";
import { compareReports } from "../reportDiff";
import type { LedgerClaim } from "../schemas";

const report = fixture as AuditReport;
const input = (claims: LedgerClaim[]): AuditReport => ({ ...report, claims });
const claim = (id: string, text: string): LedgerClaim => ({ ...report.claims[0], id, text });

describe("compareReports", () => {
  it("reports additions, removals, status changes, numeric totals, and normalized matches", () => {
    const changed = claim("previous-id", " A “quoted”  claim. ");
    const unchanged = claim("same", "Unchanged");
    const removed = claim("old", "Removed");
    const added = claim("new", "Added");
    const updated: LedgerClaim = {
      ...changed, id: "current-id", text: 'a "quoted"\nclaim.', status: "Supported",
      rubric: { ...changed.rubric, evidencePresent: "yes", supportDirectness: "direct" },
    };
    const diff = compareReports(input([changed, unchanged, removed]), input([added, updated, unchanged]));
    expect(diff.added).toEqual([added]);
    expect(diff.removed).toEqual([removed]);
    expect(diff.changed).toMatchObject([{
      previous: changed, current: updated, previousStatus: changed.status, currentStatus: "Supported",
      previousScore: expect.any(String), currentScore: expect.stringContaining("Directness: direct"),
    }]);
    expect(diff.unchangedCount).toBe(1);
    expect(diff.summary).toEqual({ previousTotal: 3, currentTotal: 3, added: 1, removed: 1, changed: 1, statusChanged: 1 });
  });

  it("matches strictly by wording and handles duplicate text one-to-one", () => {
    const previous = input([claim("1", "Existing"), claim("2", "Repeated"), claim("3", "Repeated"), claim("4", "Old wording")]);
    const current = input([claim("new", "New item"), claim("2", "Existing"), claim("3", "Repeated"), claim("4", "New wording")]);
    const diff = compareReports(previous, current);
    expect(diff.unchangedCount).toBe(2);
    expect(diff.added.map((c) => c.text)).toEqual(["New item", "New wording"]);
    expect(diff.removed.map((c) => c.text)).toEqual(["Repeated", "Old wording"]);
    expect(diff.changed).toEqual([]);
    expect(diff.summary.statusChanged).toBe(0);
  });

  it("flags evidence-only changes, but ignores citation formatting, order, and duplicates", () => {
    const prior = { ...claim("C1", "A claim"), supportPassages: ["“First” passage.", "Second passage."] };
    const reworded = { ...prior, supportPassages: ["Second passage.", '"First"\npassage.', "Second passage."] };
    expect(compareReports(input([prior]), input([reworded])).unchangedCount).toBe(1);
    for (const supportPassages of [["New evidence."], []]) {
      const diff = compareReports(input([prior]), input([{ ...prior, supportPassages }]));
      expect(diff.summary).toMatchObject({ changed: 1, statusChanged: 0 });
      expect(diff.changed).toMatchObject([{ evidenceChanged: true, currentStatus: prior.status, previousStatus: prior.status }]);
    }
  });

  it("pairs exact matches among reordered duplicates before pairing remaining edits", () => {
    const first = { ...claim("C1", "Repeated claim"), supportPassages: ["First passage."] };
    const second = { ...first, id: "C2", status: "Supported" as const };
    const third = { ...first, id: "C3", rubric: { ...first.rubric, forecastDependent: !first.rubric.forecastDependent } };
    const fourth = { ...first, id: "C4", supportPassages: ["Fourth passage."] };
    const edited = { ...first, id: "new", supportPassages: ["Replacement passage."] };
    const previous = input([first, second, third, fourth]);
    expect(compareReports(previous, input([fourth, third, second, first]))).toMatchObject({
      changed: [], added: [], removed: [], unchangedCount: 4,
    });
    expect(compareReports(previous, input([edited, fourth, third, second]))).toMatchObject({
      changed: [{ previous: first, current: edited, evidenceChanged: true }], added: [], removed: [], unchangedCount: 3,
    });
  });

  it("reports score-only changes and empty reports", () => {
    const prior = claim("a", "First");
    const current: LedgerClaim = { ...prior, rubric: { ...prior.rubric, forecastDependent: !prior.rubric.forecastDependent } };
    const diff = compareReports(input([prior]), input([current]));
    expect(diff.summary).toMatchObject({ changed: 1, statusChanged: 0 });
    expect(diff.changed[0].previousScore).not.toEqual(diff.changed[0].currentScore);
    expect(compareReports(input([]), input([]))).toMatchObject({ added: [], removed: [], changed: [], unchangedCount: 0 });
  });
});

describe("parseExportedReport", () => {
  it("accepts the existing exported JSON shape and an empty report", () => {
    expect(parseExportedReport(JSON.stringify(fixture))).toEqual(fixture);
    expect(parseExportedReport(JSON.stringify(input([])))?.claims).toEqual([]);
  });

  it("rejects malformed JSON, unrelated files, and invalid claim records", () => {
    expect(parseExportedReport("{")).toBeNull();
    expect(parseExportedReport("{}")).toBeNull();
    expect(parseExportedReport(JSON.stringify({ ...report, claims: [{ id: "invalid" }] }))).toBeNull();
  });
});
