// Regenerates the precomputed free-demo fixture: runs one real audit of the
// bundled sample memo and stores the full result at
// src/lib/fixtures/sample-audit.json. Run with: npm run fixture
// (requires ANTHROPIC_API_KEY; costs one real audit, ~$0.10).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { runAudit } from "../src/lib/pipeline";
import { SAMPLE_DOCUMENT } from "../src/lib/sample";

function loadEnvLocal(): void {
  if (process.env.ANTHROPIC_API_KEY) return;
  const path = resolve(process.cwd(), ".env.local");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set (checked env and .env.local).");
    process.exit(1);
  }
  const report = await runAudit(SAMPLE_DOCUMENT, (p) => {
    console.log(`pass ${p.pass} ${p.state}: ${p.name}`);
  });
  const out = resolve(process.cwd(), "src/lib/fixtures/sample-audit.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`\nFixture written: ${out}`);
  console.log(
    `claims=${report.claims.length} elapsed=${(report.elapsedMs / 1000).toFixed(1)}s ` +
      `tokens=${report.usage.totalTokens} cost=$${report.usage.estimatedCostUsd.toFixed(4)}`,
  );
  console.log(
    `usage: in=${report.usage.inputTokens} cacheWrite=${report.usage.cacheCreationTokens} ` +
      `cacheRead=${report.usage.cacheReadTokens} out=${report.usage.outputTokens}`,
  );
  const statuses = new Map<string, number>();
  for (const c of report.claims) statuses.set(c.status, (statuses.get(c.status) ?? 0) + 1);
  console.log("statuses:", Object.fromEntries(statuses));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
