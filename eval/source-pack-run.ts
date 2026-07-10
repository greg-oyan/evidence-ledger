// M3 source-pack eval harness.
//
// Live mode runs realistic packets in eval/source-packs/cases through hosted
// Hugging Face retrieval and Anthropic judging. It intentionally reads API
// credentials from the process environment only; it never opens .env.local.
// `npm run eval:source-pack -- --fixture` validates the bundled no-network
// sample, including its status coverage and exact source quotes.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { normalizeForMatch, verifyCitation } from "../src/lib/verifier";
import { parseSourcePack } from "../src/lib/sourcePack/parser";
import {
  SAMPLE_PRIMARY_MEMO,
  SAMPLE_SOURCE_FILES,
  SAMPLE_SOURCE_PACK_REPORT,
} from "../src/lib/sourcePack/sample";
import type {
  InMemorySourceFile,
  SourcePackClaim,
  SourcePackReport,
} from "../src/lib/sourcePack/types";

const PacketKeySchema = z.object({
  description: z.string().min(1),
  primaryMemo: z.string().min(1),
  sources: z.array(
    z.object({
      file: z.string().min(1),
      mimeType: z.string().min(1),
    }),
  ),
  expected: z.array(
    z.object({
      id: z.string().min(1),
      memoQuote: z.string().min(1),
      status: z.enum([
        "Verified by source",
        "Partially verified",
        "Source conflicts with claim",
        "Evidence not provided",
        "Not independently verifiable",
      ]),
      sourceQuote: z.string().optional(),
    }),
  ),
});

type PacketKey = z.infer<typeof PacketKeySchema>;

function inMemoryFile(path: string, mimeType: string): InMemorySourceFile {
  return {
    filename: basename(path),
    mimeType,
    data: readFileSync(path),
  };
}

function matchClaim(quote: string, claims: readonly SourcePackClaim[]): SourcePackClaim | undefined {
  const normalized = normalizeForMatch(quote);
  return claims.find((claim) => {
    const source = normalizeForMatch(claim.sourceSentence);
    return source.includes(normalized) || normalized.includes(source);
  });
}

function assertReportAgainstKey(
  report: SourcePackReport,
  key: PacketKey,
  parsedSources: Awaited<ReturnType<typeof parseSourcePack>>["sources"],
): string[] {
  const failures: string[] = [];
  for (const expected of key.expected) {
    const claim = matchClaim(expected.memoQuote, report.claims);
    if (!claim) {
      failures.push(`${expected.id}: no extracted claim matched the memo quote`);
      continue;
    }
    if (claim.status !== expected.status) {
      failures.push(`${expected.id}: expected ${expected.status}, got ${claim.status}`);
    }
    if (expected.sourceQuote) {
      const matched = claim.citations.some(
        (citation) =>
          verifyCitation(expected.sourceQuote ?? "", citation.quote) ||
          verifyCitation(citation.quote, expected.sourceQuote ?? ""),
      );
      if (!matched) failures.push(`${expected.id}: expected source quote was not rendered`);
    }
  }

  for (const claim of report.claims) {
    if (claim.status !== "Verified by source" && !claim.evidenceRequest?.trim()) {
      failures.push(`${claim.id}: non-verified claim has no evidence request`);
    }
    for (const citation of claim.citations) {
      const source = parsedSources.find((candidate) => candidate.id === citation.sourceId);
      if (!source || !verifyCitation(citation.quote, source.text)) {
        failures.push(`${claim.id}: rendered citation is absent from its parsed source`);
      }
    }
  }
  return failures;
}

async function runFixture(): Promise<void> {
  const pack = await parseSourcePack(
    { filename: "Northstar-Primary-Memo.txt", mimeType: "text/plain", text: SAMPLE_PRIMARY_MEMO },
    SAMPLE_SOURCE_FILES.map((source) => ({
      filename: source.name,
      mimeType: source.type,
      data: new TextEncoder().encode(source.text),
    })),
  );
  const expectedStatuses = Object.values(SAMPLE_SOURCE_PACK_REPORT.summary);
  if (expectedStatuses.some((count) => count < 1)) {
    throw new Error("The bundled sample does not cover all five source-pack statuses.");
  }
  const fixtureKey = PacketKeySchema.parse({
    description: "Bundled Northstar sample",
    primaryMemo: "Northstar-Primary-Memo.txt",
    sources: SAMPLE_SOURCE_FILES.map((source) => ({ file: source.name, mimeType: source.type })),
    expected: SAMPLE_SOURCE_PACK_REPORT.claims.map((claim) => ({
      id: claim.id,
      memoQuote: claim.sourceSentence,
      status: claim.status,
      sourceQuote: claim.citations[0]?.quote,
    })),
  });
  const failures = assertReportAgainstKey(SAMPLE_SOURCE_PACK_REPORT, fixtureKey, pack.sources);
  if (failures.length > 0) throw new Error(failures.join("\n"));
  console.log("SOURCE-PACK FIXTURE: PASS");
  console.log(
    `claims=${SAMPLE_SOURCE_PACK_REPORT.claims.length} statuses=5/5 ` +
      `citations=${SAMPLE_SOURCE_PACK_REPORT.verifierStats.passed}/${SAMPLE_SOURCE_PACK_REPORT.verifierStats.checked} ` +
      "paidApiCalls=0",
  );
}

async function runLive(): Promise<void> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is not set in the process environment.");
  }
  if (!process.env.HF_TOKEN && !process.env.HUGGING_FACE_API_KEY) {
    throw new Error("HF_TOKEN (or HUGGING_FACE_API_KEY) is not set in the process environment.");
  }

  const { runSourcePackVerification } = await import("../src/lib/sourcePack/pipeline");
  const casesRoot = resolve(process.cwd(), "eval/source-packs/cases");
  const caseNames = readdirSync(casesRoot).filter((name) =>
    existsSync(join(casesRoot, name, "packet.json")),
  );
  if (caseNames.length === 0) throw new Error(`No source-pack cases found under ${casesRoot}.`);

  let failed = false;
  for (const caseName of caseNames) {
    const caseRoot = join(casesRoot, caseName);
    const key = PacketKeySchema.parse(
      JSON.parse(readFileSync(join(caseRoot, "packet.json"), "utf8")),
    );
    const memoPath = join(caseRoot, key.primaryMemo);
    const memo = readFileSync(memoPath, "utf8");
    const sources = key.sources.map((source) =>
      inMemoryFile(join(caseRoot, "sources", source.file), source.mimeType),
    );
    const pack = await parseSourcePack(
      { filename: basename(memoPath), mimeType: "text/plain", text: memo },
      sources,
    );
    const report = await runSourcePackVerification(pack, (event) => {
      if (event.stage === "complete") process.stdout.write(`  ${event.message}\n`);
    });
    const failures = assertReportAgainstKey(report, key, pack.sources);
    failed ||= failures.length > 0;
    console.log(`\n${caseName}: ${failures.length === 0 ? "PASS" : "FAIL"}`);
    for (const failure of failures) console.log(`  ${failure}`);
    console.log(
      `  claims=${report.claims.length} tokens=${report.metrics.totalTokens} ` +
        `embeddingCalls=${report.metrics.embeddingCalls} anthropicCalls=${report.metrics.anthropicCalls} ` +
        `latency=${(report.metrics.latencyMs / 1000).toFixed(1)}s ` +
        `cost=$${report.metrics.estimatedCostUsd.toFixed(4)} retries=${report.metrics.retrievalRetryCount}`,
    );
  }
  if (failed) process.exitCode = 1;
}

async function main(): Promise<void> {
  if (process.argv.includes("--fixture")) {
    await runFixture();
  } else {
    await runLive();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
