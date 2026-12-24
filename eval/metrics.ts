import { MODEL } from "../src/lib/config";
import { evaluateModel, prepareBenchmark, reportBenchmarkError } from "./benchmark";
import { readResults, writeResults } from "./results";

async function main() {
  const input = prepareBenchmark();
  if (!input) return;
  const previous = readResults();
  const metrics = await evaluateModel(MODEL, input.documents, input.runs);
  if (metrics) writeResults({ ...previous, version: 1, metrics });
}

main().catch(reportBenchmarkError);
