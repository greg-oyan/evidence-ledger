import { MODEL } from "../src/lib/config";
import type { AuditModel } from "../src/lib/pipeline";
import { evaluateModel, prepareBenchmark, reportBenchmarkError } from "./benchmark";
import { readResults, writeResults } from "./results";

// Standard Anthropic API rates in USD per million tokens; excludes custom discounts.
const alternatives: AuditModel[] = [
  { id: "claude-haiku-4-5-20251001", inputPricePerMtok: 1, outputPricePerMtok: 5 },
  { id: "claude-opus-4-6", inputPricePerMtok: 5, outputPricePerMtok: 25 },
];

async function main() {
  const input = prepareBenchmark();
  if (!input) return;
  const previous = readResults();
  const byModel = new Map(previous?.modelComparison?.map((batch) => [batch.model, batch]));
  let completed = false;
  for (const [id, override] of [[MODEL, undefined], ...alternatives.map((model) => [model.id, model] as const)] as const) {
    const batch = await evaluateModel(id, input.documents, input.runs, override);
    if (batch) {
      byModel.set(id, batch);
      completed = true;
    }
  }
  if (completed) writeResults({ ...previous, version: 1, modelComparison: [...byModel.values()] });
}

main().catch(reportBenchmarkError);
