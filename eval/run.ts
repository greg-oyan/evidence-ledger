// Eval harness: `npm run eval` (optionally `npm run eval -- --dir <path>`).
//
// Reads <dir>/docs/*.txt with matching <dir>/keys/<name>.json answer keys,
// runs the full seven-pass pipeline on each document, and scores:
//   - False flags: claims marked "No support found" that the key says are
//     supported. ANY false flag fails the run (exit code 1).
//   - Recall: fraction of the key's planted unsupported claims whose matching
//     extracted claim was marked "No support found".
//   - Contradiction catch rate, citation verifier stats, tokens/cost/seconds.
//
// Key schema: see eval/README.md.

import { resolve } from "node:path";
import { runAudit } from "../src/lib/pipeline";
import type { LedgerReport } from "../src/lib/schemas";
import { loadCorpus, loadEnvLocal, matchClaims, type EvalKey } from "./corpus";

interface DocResult {
  name: string;
  claims: number;
  falseFlags: string[];
  recallCaught: number;
  recallTotal: number;
  notExtracted: string[];
  contradictionsCaught: number;
  contradictionsTotal: number;
  citationsPassed: number;
  citationsChecked: number;
  tokens: number;
  costUsd: number;
  seconds: number;
}

async function evalDocument(name: string, document: string, key: EvalKey): Promise<DocResult> {
  process.stdout.write(`\n=== ${name} ===\n`);
  const report: LedgerReport = await runAudit(document, (p) => {
    if (p.state === "done") process.stdout.write(`  pass ${p.pass} done: ${p.name}\n`);
  });

  const falseFlags: string[] = [];
  const notExtracted: string[] = [];
  for (const entry of key.supported) {
    const matches = matchClaims(entry.quote, report.claims);
    if (matches.length === 0) {
      notExtracted.push(`supported/${entry.id}`);
      continue;
    }
    for (const claim of matches) {
      if (claim.status === "No support found") {
        falseFlags.push(
          `${entry.id}: key says supported, pipeline said "No support found" (claim ${claim.id}: ${claim.text})`,
        );
      }
    }
  }

  let recallCaught = 0;
  for (const entry of key.unsupported) {
    const matches = matchClaims(entry.quote, report.claims);
    if (matches.length === 0) {
      notExtracted.push(`unsupported/${entry.id}`);
      continue;
    }
    if (matches.some((c) => c.status === "No support found")) recallCaught += 1;
  }

  let contradictionsCaught = 0;
  for (const entry of key.contradictions) {
    const matches = [
      ...matchClaims(entry.quoteA, report.claims),
      ...matchClaims(entry.quoteB, report.claims),
    ];
    if (matches.some((c) => c.rubric.contradicted)) contradictionsCaught += 1;
  }

  return {
    name,
    claims: report.claims.length,
    falseFlags,
    recallCaught,
    recallTotal: key.unsupported.length,
    notExtracted,
    contradictionsCaught,
    contradictionsTotal: key.contradictions.length,
    citationsPassed: report.verifierStats.passed,
    citationsChecked: report.verifierStats.checked,
    tokens: report.usage.totalTokens,
    costUsd: report.usage.estimatedCostUsd,
    seconds: report.elapsedMs / 1000,
  };
}

function pad(value: string | number, width: number): string {
  return String(value).padEnd(width);
}

async function main(): Promise<void> {
  loadEnvLocal();
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set (checked env and .env.local).");
    process.exit(1);
  }

  const dirFlag = process.argv.indexOf("--dir");
  const root = resolve(dirFlag > -1 ? process.argv[dirFlag + 1] : "eval");
  const { documents, errors } = loadCorpus(root, process.argv.includes("--include-drafts"));
  const results: DocResult[] = [];
  let hadError = errors.length > 0;
  for (const error of errors) console.error(error);
  if (!hadError && documents.length === 0) {
    console.log("No approved documents to evaluate. Draft keys are skipped by default.");
    return;
  }
  for (const { name, document, key } of documents) {
    try {
      results.push(await evalDocument(name, document, key));
    } catch (err) {
      console.error(`  ERROR running ${name}: ${err instanceof Error ? err.message : err}`);
      hadError = true;
    }
  }

  console.log("\n===================== EVAL SUMMARY =====================");
  console.log(
    pad("document", 22) +
      pad("claims", 8) +
      pad("false", 7) +
      pad("recall", 10) +
      pad("contra", 8) +
      pad("citations", 11) +
      pad("tokens", 9) +
      pad("cost", 9) +
      "secs",
  );
  for (const r of results) {
    console.log(
      pad(r.name, 22) +
        pad(r.claims, 8) +
        pad(r.falseFlags.length, 7) +
        pad(`${r.recallCaught}/${r.recallTotal}`, 10) +
        pad(`${r.contradictionsCaught}/${r.contradictionsTotal}`, 8) +
        pad(`${r.citationsPassed}/${r.citationsChecked}`, 11) +
        pad(r.tokens, 9) +
        pad(`$${r.costUsd.toFixed(4)}`, 9) +
        r.seconds.toFixed(1),
    );
  }

  const totalFalseFlags = results.flatMap((r) => r.falseFlags);
  const recallCaught = results.reduce((a, r) => a + r.recallCaught, 0);
  const recallTotal = results.reduce((a, r) => a + r.recallTotal, 0);
  const recallPct = recallTotal > 0 ? (100 * recallCaught) / recallTotal : 100;

  console.log("---------------------------------------------------------");
  console.log(
    `false flags: ${totalFalseFlags.length} | recall: ${recallCaught}/${recallTotal} (${recallPct.toFixed(0)}%)` +
      ` | gate needs: 0 false flags and >=80% recall`,
  );
  for (const r of results) {
    for (const ff of r.falseFlags) console.log(`  FALSE FLAG [${r.name}] ${ff}`);
    for (const ne of r.notExtracted) {
      console.log(`  note [${r.name}]: key entry ${ne} matched no extracted claim`);
    }
  }

  if (totalFalseFlags.length > 0) {
    console.error("\nRESULT: FAIL - false flag(s) present. Zero false flags is a shipping blocker.");
    process.exit(1);
  }
  if (hadError) {
    console.error("\nRESULT: FAIL - one or more documents failed to run.");
    process.exit(1);
  }
  console.log("\nRESULT: PASS (no false flags; judge recall against the 80% gate yourself)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
