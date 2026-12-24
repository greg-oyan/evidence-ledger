import { createFormulaEngine, type RecalculatedCell } from "@/lib/formulaEngine";
import { runStress, type StressResult } from "@/lib/modelStress";
import type { ModelCell } from "@/lib/workbookModel";
import { readWorkbook } from "@/lib/workbookReader";

export type ModelRequest = { type: "load"; bytes: ArrayBuffer } |
  { type: "stress"; settings: Parameters<typeof runStress>[1] };
export type ModelResponse =
  | { type: "model"; cells: ModelCell[]; formulas: RecalculatedCell[] }
  | { type: "stress"; result: StressResult }
  | { type: "error"; operation: ModelRequest["type"]; message: string };

let engine: ReturnType<typeof createFormulaEngine> | undefined;

self.onmessage = async ({ data }: MessageEvent<ModelRequest>) => {
  let response: ModelResponse;
  try {
    if (data.type === "load") {
      const model = await readWorkbook(data.bytes);
      engine = createFormulaEngine(model);
      const calculation = engine.recalculate();
      const verified = new Set(calculation.filter((item) => item.status === "matches Excel cache").map((item) => item.key));
      const formulas = calculation.map((item) => {
        if (!verified.has(item.key)) return item;
        const { inputs, formulas } = engine!.upstream(item.key);
        return { ...item, inputs: formulas.every((key) => verified.has(key)) ? inputs : [] };
      });
      response = { type: "model", cells: model.cells, formulas };
    } else {
      if (!engine) throw new Error("Load a model first.");
      response = { type: "stress", result: runStress(engine, data.settings) };
    }
  } catch (error) {
    response = { type: "error", operation: data.type,
      message: error instanceof Error ? error.message : "The spreadsheet could not be processed." };
  }
  self.postMessage(response);
};
