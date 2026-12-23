import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { DERIVED_STATUSES } from "../src/lib/schemas";

const rate = z.number().min(0).max(1).nullable();
const count = z.number().int().nonnegative();
const totals = z.object({ mean: z.number().nonnegative().nullable(), total: z.number().nonnegative() });
const Status = z.enum(DERIVED_STATUSES);
const Miss = z.object({
  kind: z.enum(["false_flag", "missed_unsupported"]),
  document: z.string(),
  run: count,
  keyId: z.string(),
  quote: z.string(),
  claimId: z.string().nullable(),
  actualStatus: z.union([Status, z.literal("Not extracted")]),
});
const Batch = z.object({
  model: z.string(),
  timestamp: z.iso.datetime(),
  runs: z.array(z.object({
    document: z.string(),
    run: count,
    truePositives: count,
    falseFlags: count,
    recallTotal: count,
    observations: z.record(z.string(), z.array(Status)),
    misses: z.array(Miss),
    costUsd: z.number().nonnegative(),
    tokens: count,
    seconds: z.number().nonnegative(),
  })),
  summary: z.object({
    documentsEvaluated: count,
    precision: rate,
    recall: rate,
    falseFlags: count,
    allRunAgreement: rate,
    pairwiseAgreement: rate,
    costUsd: totals,
    tokens: totals,
    seconds: totals,
    misses: z.array(Miss),
  }),
});

const Results = z.object({
  version: z.literal(1),
  metrics: Batch.optional(),
  modelComparison: z.array(Batch).optional(),
});

export type EvalBatch = z.infer<typeof Batch>;
export type EvalResults = z.infer<typeof Results>;

export function parseResults(raw: string): EvalResults {
  return Results.parse(JSON.parse(raw));
}

export function readResults(): EvalResults | null {
  try {
    return parseResults(readFileSync(join(process.cwd(), "eval/results/latest.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function writeResults(results: EvalResults): void {
  const path = join(process.cwd(), "eval/results/latest.json");
  const output = JSON.stringify(Results.parse(results), null, 2);
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${output}\n`, "utf8");
  renameSync(tempPath, path);
  console.log("Wrote eval/results/latest.json.");
}
