import type { DerivedStatus, LedgerClaim, LedgerReport } from "../src/lib/schemas";
import { matchClaims, type EvalKey } from "./corpus";

export type ActualStatus = DerivedStatus | "Not extracted";
type Claim = Pick<LedgerClaim, "id" | "sourceSentence" | "status">;
export type Miss = {
  kind: "false_flag" | "missed_unsupported";
  document: string;
  run: number;
  keyId: string;
  quote: string;
  claimId: string | null;
  actualStatus: ActualStatus;
};

export function scoreRun(
  document: string,
  run: number,
  key: EvalKey,
  report: Pick<LedgerReport, "usage" | "elapsedMs"> & { claims: Claim[] },
) {
  const misses: Miss[] = [];
  const observations: Record<string, DerivedStatus[]> = {};
  let truePositives = 0;
  let falseFlags = 0;
  for (const label of ["supported", "unsupported"] as const) {
    for (const entry of key[label]) {
      const matches = matchClaims(entry.quote, report.claims);
      observations[`${label}/${entry.id}`] = [...new Set(matches.map((claim) => claim.status))].sort();
      const flags = matches.filter((claim) => claim.status === "No support found");
      const recordMiss = (kind: Miss["kind"], claim?: Claim) => {
        misses.push({
          kind,
          document,
          run,
          keyId: entry.id,
          quote: entry.quote,
          claimId: claim?.id ?? null,
          actualStatus: claim?.status ?? "Not extracted",
        });
      };
      if (label === "supported" && flags.length) {
        falseFlags++;
        flags.forEach((claim) => recordMiss("false_flag", claim));
      } else if (label === "unsupported" && flags.length) {
        truePositives++;
      } else if (label === "unsupported") {
        if (matches.length) matches.forEach((claim) => recordMiss("missed_unsupported", claim));
        else recordMiss("missed_unsupported");
      }
    }
  }
  return {
    document,
    run,
    truePositives,
    falseFlags,
    recallTotal: key.unsupported.length,
    observations,
    misses,
    costUsd: report.usage.estimatedCostUsd,
    tokens: report.usage.totalTokens,
    seconds: report.elapsedMs / 1000,
  };
}

type ScoredRun = ReturnType<typeof scoreRun>;

function ratio(numerator: number, denominator: number) {
  return denominator ? numerator / denominator : null;
}

export function summarizeRuns(runs: readonly ScoredRun[]) {
  const groups = new Map<string, ScoredRun[]>();
  let truePositives = 0;
  let falseFlags = 0;
  let recallTotal = 0;
  let costUsd = 0;
  let tokens = 0;
  let seconds = 0;
  for (const run of runs) {
    if (!groups.has(run.document)) groups.set(run.document, []);
    groups.get(run.document)!.push(run);
    truePositives += run.truePositives;
    falseFlags += run.falseFlags;
    recallTotal += run.recallTotal;
    costUsd += run.costUsd;
    tokens += run.tokens;
    seconds += run.seconds;
  }

  let agreeingEntries = 0;
  let comparableEntries = 0;
  let agreeingPairs = 0;
  let comparablePairs = 0;
  for (const docRuns of groups.values()) {
    if (docRuns.length < 2) continue;
    const entries = new Set(docRuns.flatMap(({ observations }) => Object.keys(observations)));
    for (const entry of entries) {
      const statuses = docRuns.map(({ observations }) => observations[entry]?.join("|") ?? "");
      if (statuses.every((status) => !status)) continue;
      comparableEntries++;
      if (new Set(statuses).size === 1) agreeingEntries++;
      for (let i = 0; i < statuses.length; i++) {
        for (let j = i + 1; j < statuses.length; j++) {
          if (!statuses[i] && !statuses[j]) continue;
          comparablePairs++;
          if (statuses[i] === statuses[j]) agreeingPairs++;
        }
      }
    }
  }
  return {
    documentsEvaluated: groups.size,
    precision: ratio(truePositives, truePositives + falseFlags),
    recall: ratio(truePositives, recallTotal),
    falseFlags,
    allRunAgreement: ratio(agreeingEntries, comparableEntries),
    pairwiseAgreement: ratio(agreeingPairs, comparablePairs),
    costUsd: { mean: ratio(costUsd, runs.length), total: costUsd },
    tokens: { mean: ratio(tokens, runs.length), total: tokens },
    seconds: { mean: ratio(seconds, runs.length), total: seconds },
    misses: runs.flatMap((run) => run.misses),
  };
}
