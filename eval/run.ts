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

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { runAudit } from "../src/lib/pipeline";
import type { LedgerClaim, LedgerReport } from "../src/lib/schemas";
import { normalizeForMatch } from "../src/lib/verifier";

const KeySchema = z.object({
  description: z.string().optional(),
  supported: z.array(z.object({ id: z.string(), quote: z.string().min(1) })),
  unsupported: z.array(z.object({ id: z.string(), quote: z.string().min(1) })),
  contradictions: z.array(
    z.object({ id: z.string(), quoteA: z.string().min(1), quoteB: z.string().min(1) }),
  ),
});
type EvalKey = z.infer<typeof KeySchema>;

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

function loadEnvLocal(): void {
  if (process.env.ANTHROPIC_API_KEY) return;
  const path = resolve(process.cwd(), ".env.local");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

// A key entry matches an extracted claim when the entry's verbatim quote is
// contained in the claim's source sentence (both normalized the same way the
// citation verifier normalizes), or vice versa for quotes longer than the
// extracted sentence.
function matchClaims(quote: string, claims: LedgerClaim[]): LedgerClaim[] {
  const q = normalizeForMatch(quote);
  return claims.filter((c) => {
    const s = normalizeForMatch(c.sourceSentence);
    return s.includes(q) || q.includes(s);
  });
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
  const docsDir = join(root, "docs");
  const keysDir = join(root, "keys");
  if (!existsSync(docsDir) || !existsSync(keysDir)) {
    console.error(`Expected ${docsDir} and ${keysDir} to exist.`);
    process.exit(1);
  }

  const docFiles = readdirSync(docsDir).filter((f) => f.endsWith(".txt"));
  if (docFiles.length === 0) {
    console.error(`No .txt documents found in ${docsDir}.`);
    process.exit(1);
  }

  const results: DocResult[] = [];
  let hadError = false;
  for (const file of docFiles) {
    const name = basename(file, ".txt");
    const keyPath = join(keysDir, `${name}.json`);
    if (!existsSync(keyPath)) {
      console.error(`Missing answer key: ${keyPath}`);
      hadError = true;
      continue;
    }
    // Tolerate a UTF-8 BOM - Windows editors commonly add one to JSON files.
    const keyRaw = readFileSync(keyPath, "utf8").replace(/^﻿/, "");
    const key = KeySchema.parse(JSON.parse(keyRaw));
    const document = readFileSync(join(docsDir, file), "utf8");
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
