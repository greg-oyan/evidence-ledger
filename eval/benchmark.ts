import { runAudit, PipelineError, type AuditModel } from "../src/lib/pipeline";
import { verifyCitation } from "../src/lib/verifier";
import { loadCorpus, loadEnvLocal, type EvalDocument } from "./corpus";
import type { EvalBatch } from "./results";
import { scoreRun, summarizeRuns } from "./scoring";

export function prepareBenchmark() {
  loadEnvLocal();
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log("Pending: ANTHROPIC_API_KEY is not set (checked env and .env.local). No runs recorded.");
    return null;
  }
  if (!process.argv.includes("--live")) {
    console.log("No API calls made. Pass --live only if authorized to incur usage charges.");
    return null;
  }
  const flagIndex = process.argv.indexOf("--runs");
  const runs = flagIndex === -1 ? 5 : Number(process.argv[flagIndex + 1]);
  if (!Number.isSafeInteger(runs) || runs < 1) {
    throw new Error("--runs requires a positive integer.");
  }
  const { documents, errors } = loadCorpus("eval");
  if (errors.length) throw new Error(errors.join("\n"));
  for (const { name, document, key } of documents) {
    for (const { id, quote } of [...key.supported, ...key.unsupported]) {
      if (!verifyCitation(quote, document)) throw new Error(`${name}/${id}: key quote does not match the document.`);
    }
  }
  if (documents.length === 0) {
    console.log("Pending: no approved evaluation documents. No runs recorded.");
    return null;
  }
  return { documents, runs };
}

export async function evaluateModel(
  model: string,
  documents: EvalDocument[],
  repetitions: number,
  override?: AuditModel,
): Promise<EvalBatch | null> {
  const runs: EvalBatch["runs"] = [];
  for (const { name, document, key } of documents) {
    for (let run = 1; run <= repetitions; run++) {
      console.log(`${model}: ${name} (run ${run}/${repetitions})`);
      try {
        const report = await runAudit(document, () => {}, override);
        runs.push(scoreRun(name, run, key, report));
      } catch (error) {
        const detail = error instanceof PipelineError ? error.message : "Unexpected audit failure.";
        console.error(`${model}: ${name}, run ${run}: ${detail} Incomplete batch not published.`);
        process.exitCode = 1;
        return null;
      }
    }
  }
  return { model, timestamp: new Date().toISOString(), runs, summary: summarizeRuns(runs) };
}

export function reportBenchmarkError(error: unknown) {
  console.error(error instanceof Error ? error.message : "Evaluation could not be completed.");
  process.exitCode = 1;
}
