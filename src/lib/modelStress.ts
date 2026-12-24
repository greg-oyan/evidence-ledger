import { createFormulaEngine, excelNumbersEqual } from "./formulaEngine";

export type StressRange = { key: string; min: number; max: number };
export type StressResult = {
  baseline: number;
  baselinePasses: boolean;
  trials: number;
  joint: { flips: number; invalid: number };
  ranking: { key: string; flips: number; invalid: number }[];
};
export const STRESS_TRIALS = 3000;
export const MAX_STRESS_INPUTS = 8;

export function runStress(engine: ReturnType<typeof createFormulaEngine>, settings: {
  output: string; threshold: number; direction: "atLeast" | "atMost"; ranges: StressRange[]; seed?: number;
}): StressResult {
  const { output, threshold, direction, ranges, seed = 2026 } = settings;
  const { inputs, formulas } = engine.upstream(output);
  const cache = new Map(engine.recalculate().map((cell) => [cell.key, cell.status]));
  if (!formulas.length || formulas.some((key) => cache.get(key) !== "matches Excel cache")) {
    throw new Error("Choose a formula whose calculation and upstream formulas match the saved Excel values.");
  }
  if (!Number.isFinite(threshold) || ranges.length < 1 || ranges.length > MAX_STRESS_INPUTS ||
    new Set(ranges.map((range) => range.key)).size !== ranges.length ||
    ranges.some(({ key, min, max }) => !inputs.includes(key) || !Number.isFinite(min) || !Number.isFinite(max) ||
      min > max || !Number.isFinite(max - min))) {
    throw new Error("Use finite ranges on numeric inputs to the output formula, with minimum ≤ maximum.");
  }
  let state = seed >>> 0;
  function random() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  const passes = (value: number) => excelNumbersEqual(value, threshold) ||
    (direction === "atLeast" ? value > threshold : value < threshold);
  const baseline = engine.evaluate()(output);
  const baselinePasses = passes(baseline);
  const joint = { flips: 0, invalid: 0 };
  const ranking = ranges.map(({ key }) => ({ key, flips: 0, invalid: 0 }));
  const deadline = performance.now() + 8000;
  function score(tally: { flips: number; invalid: number }, changes: ReadonlyMap<string, number>) {
    try {
      if (passes(engine.evaluate(changes)(output)) !== baselinePasses) tally.flips++;
    } catch {
      tally.invalid++;
    }
  }
  for (let i = 0; i < STRESS_TRIALS; i++) {
    if (performance.now() > deadline) throw new Error("This model is too complex for the stress test. Use a smaller model.");
    const changes = new Map(ranges.map(({ key, min, max }) => [key, min + random() * (max - min)]));
    score(joint, changes);
    ranking.forEach((tally) => score(tally, new Map([[tally.key, changes.get(tally.key)!]])));
  }
  ranking.sort((a, b) => b.flips - a.flips || a.key.localeCompare(b.key));
  return { baseline, baselinePasses, trials: STRESS_TRIALS, joint, ranking };
}
