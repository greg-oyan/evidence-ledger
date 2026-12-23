import { formatRubricScore, type AuditReport } from "./reportData";
import type { DerivedStatus, LedgerClaim } from "./schemas";
import { normalizeForMatch } from "./verifier";

export type ReportDiff = {
  added: LedgerClaim[];
  removed: LedgerClaim[];
  changed: {
    previous: LedgerClaim;
    current: LedgerClaim;
    previousStatus: DerivedStatus;
    currentStatus: DerivedStatus;
    previousScore: string;
    currentScore: string;
  }[];
  unchangedCount: number;
  summary: {
    previousTotal: number;
    currentTotal: number;
    added: number;
    removed: number;
    changed: number;
    statusChanged: number;
  };
};

function normalizeClaim(text: string): string {
  return normalizeForMatch(text).toLowerCase();
}

export function compareReports(previous: AuditReport, current: AuditReport): ReportDiff {
  const unmatched = new Set(previous.claims.keys());
  const matches = new Map<number, number>();

  function matchBy(key: (claim: LedgerClaim) => string) {
    const byKey = new Map<string, number[]>();
    for (const index of unmatched) {
      const value = key(previous.claims[index]);
      if (!value) continue;
      const queue = byKey.get(value) ?? [];
      if (!byKey.has(value)) byKey.set(value, queue);
      queue.push(index);
    }
    for (const [index, claim] of current.claims.entries()) {
      if (matches.has(index)) continue;
      const match = byKey.get(key(claim))?.shift();
      if (match === undefined) continue;
      unmatched.delete(match);
      matches.set(index, match);
    }
  }

  matchBy((claim) => normalizeClaim(claim.text));
  matchBy((claim) => claim.id);
  const added: LedgerClaim[] = [];
  const removed = Array.from(unmatched, (index) => previous.claims[index]);
  const changed: ReportDiff["changed"] = [];
  let unchangedCount = 0;
  let statusChanged = 0;
  for (const [index, claim] of current.claims.entries()) {
    const match = matches.get(index);
    if (match === undefined) {
      added.push(claim);
      continue;
    }
    const prior = previous.claims[match];
    const previousScore = formatRubricScore(prior.rubric);
    const currentScore = formatRubricScore(claim.rubric);
    if (prior.status !== claim.status) statusChanged++;
    if (prior.status !== claim.status || previousScore !== currentScore || prior.type !== claim.type ||
      normalizeClaim(prior.text) !== normalizeClaim(claim.text)) {
      changed.push({ previous: prior, current: claim, previousStatus: prior.status, currentStatus: claim.status, previousScore, currentScore });
    } else unchangedCount++;
  }
  return { added, removed, changed, unchangedCount, summary: {
    previousTotal: previous.claims.length, currentTotal: current.claims.length,
    added: added.length, removed: removed.length, changed: changed.length, statusChanged,
  } };
}
