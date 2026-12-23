import { useEffect, useMemo, useRef, useState } from "react";
import { excelNumbersEqual } from "@/lib/formulaEngine";
import { numbersInDocument } from "@/lib/modelNumbers";
import { MAX_STRESS_INPUTS, STRESS_TRIALS, type StressResult } from "@/lib/modelStress";
import { MAX_MODEL_BYTES, modelCellKey } from "@/lib/workbookModel";
import type { ModelRequest, ModelResponse } from "./model.worker";

const control = "rounded border border-muted/60 bg-background px-2 py-1.5 text-sm disabled:opacity-60";
const showNumber = (value: number | undefined) => value === undefined ? "—" : String(Number(value.toPrecision(15)));
const cellName = (key: string) => key.replace(/!(?=[^!]+$)/, " · ");
type Model = Extract<ModelResponse, { type: "model" }>;

export default function SpreadsheetLink({ document }: { document: string }) {
  const worker = useRef<Worker | null>(null);
  const [filename, setFilename] = useState("");
  const [model, setModel] = useState<Model | null>(null);
  const [busy, setBusy] = useState<"load" | "stress" | null>(null);
  const [error, setError] = useState("");
  const [selectedNumber, setSelectedNumber] = useState("");
  const [links, setLinks] = useState<Record<string, string>>({});
  const [output, setOutput] = useState("");
  const [threshold, setThreshold] = useState("");
  const [direction, setDirection] = useState<"atLeast" | "atMost">("atLeast");
  const [ranges, setRanges] = useState<Record<string, [string, string]>>({});
  const [result, setResult] = useState<StressResult | null>(null);
  const { numbers, truncated } = useMemo(() => numbersInDocument(document), [document]);
  const data = useMemo(() => {
    const formulas = new Map(model?.formulas.map((item) => [item.key, item]));
    const cells = model?.cells.flatMap((cell) => {
      const key = modelCellKey(cell);
      const formula = formulas.get(key);
      return formula || cell.value !== undefined ? [{ key, label: cell.sheet + "!" + cell.address,
        cached: cell.value, value: formula ? formula.value : cell.value, formula }] : [];
    }) ?? [];
    return { formulas, cells, byKey: new Map(cells.map((cell) => [cell.key, cell])) };
  }, [model]);
  const number = selectedNumber === "" ? undefined : numbers[Number(selectedNumber)];
  const candidates = number ? data.cells.filter((cell) => cell.value !== undefined &&
    excelNumbersEqual(cell.value, number.value)) : [];
  const comparison = data.byKey.get(links[selectedNumber]);
  const inputs = data.formulas.get(output)?.inputs ?? [];

  useEffect(() => () => {
    worker.current?.terminate();
    worker.current = null;
  }, []);

  async function load(file: File) {
    worker.current?.terminate();
    worker.current = null;
    setModel(null);
    setLinks({});
    setOutput("");
    setRanges({});
    setResult(null);
    setThreshold("");
    setError("");
    setFilename(file.name);
    if (!/\.xlsx$/i.test(file.name) || file.size > MAX_MODEL_BYTES) {
      setError("Choose an .xlsx model no larger than 5 MB.");
      return;
    }
    setBusy("load");
    try {
      const next = new Worker(new URL("./model.worker.ts", import.meta.url));
      worker.current = next;
      next.onmessage = ({ data }: MessageEvent<ModelResponse>) => {
        if (worker.current !== next) return;
        setBusy(null);
        if (data.type === "model") setModel(data);
        else if (data.type === "stress") setResult(data.result);
        else setError(data.message);
      };
      next.onerror = () => {
        if (worker.current !== next) return;
        setBusy(null);
        setError("The workbook could not be processed in this browser. Try another workbook.");
      };
      const bytes = await file.arrayBuffer();
      if (worker.current === next) next.postMessage({ type: "load", bytes } satisfies ModelRequest, [bytes]);
    } catch {
      setBusy(null);
      setError("Could not read the workbook in this browser.");
    }
  }

  function stress() {
    if (!worker.current) return;
    setError("");
    setResult(null);
    const selected = Object.entries(ranges);
    if (!threshold.trim() || !selected.length || selected.some(([, [min, max]]) => !min.trim() || !max.trim())) {
      setError("Enter a threshold and both bounds for at least one input.");
      return;
    }
    setBusy("stress");
    worker.current.postMessage({ type: "stress", settings: { output, threshold: Number(threshold), direction,
      ranges: selected.map(([key, [min, max]]) => ({ key, min: Number(min), max: Number(max) })) } } satisfies ModelRequest);
  }

  return (
    <details className="mt-6 rounded-lg border border-border-subtle bg-surface p-4">
      <summary className="cursor-pointer text-sm font-semibold text-primary">Spreadsheet link and stress test</summary>
      <div className="mt-3 space-y-4 text-sm">
        <p className="text-muted">Compare document figures against a separate Excel model. The workbook and trials stay in this tab.</p>
        <label className="block">Choose a spreadsheet model (.xlsx)
          <input type="file" accept=".xlsx" className="mt-1 block w-full text-sm" disabled={Boolean(busy)}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void load(file);
            }} />
        </label>
        {busy === "load" && <p role="status">Reading and recalculating the workbook…</p>}
        {model && <>
          <p className="break-words"><strong>{filename}</strong>: {data.cells.length} numeric or formula {data.cells.length === 1 ? "cell" : "cells"}; {data.formulas.size} {data.formulas.size === 1 ? "formula" : "formulas"}. Hardcoded values are flagged, not assumed incorrect.</p>
          <div className="space-y-2">
            <h3 className="font-semibold">Link a document figure</h3>
            {!numbers.length && <p className="text-muted">{document ? "No recognizable numeric figures in this document." : "The original document is not in this tab."}</p>}
            {numbers.length > 0 && <>
              {truncated && <p className="text-muted">Showing the first 200 numeric occurrences.</p>}
              <label className="block">Document figure
                <select className={control + " mt-1 block w-full"} value={selectedNumber} onChange={(event) => setSelectedNumber(event.target.value)}>
                  <option value="">Select a figure</option>
                  {numbers.map((item, index) => <option key={item.offset} value={index}>{item.token} — {item.context}</option>)}
                </select>
              </label>
              {number && <>
                <p className="break-words text-muted">{number.context}</p>
                <p>{candidates.length
                  ? candidates.length + (candidates.length === 1 ? " equal-value candidate" : " equal-value candidates") + "; choose the cell intended by the document."
                  : "No equal-value cell found. Choose the intended cell to check for a mismatch."}</p>
                <label className="block">Intended model cell
                  <select className={control + " mt-1 block w-full"} value={links[selectedNumber] ?? ""}
                    onChange={(event) => setLinks({ ...links, [selectedNumber]: event.target.value })}>
                    <option value="">Select a cell</option>
                    <optgroup label="Equal-value candidates">
                      {candidates.map((cell) => <option key={cell.key} value={cell.key}>{cell.label}: {showNumber(cell.value)}</option>)}
                    </optgroup>
                    <optgroup label="Other cells">
                      {data.cells.filter((cell) => !candidates.includes(cell)).map((cell) =>
                        <option key={cell.key} value={cell.key}>{cell.label}: {showNumber(cell.value)}</option>)}
                    </optgroup>
                  </select>
                </label>
                {comparison && <p aria-live="polite" className="break-words">
                  <strong>{comparison.value === undefined ? "Not checked" : excelNumbersEqual(comparison.value, number.value) ? "Match" : "Mismatch"}:</strong>{" "}
                  document {showNumber(number.value)} vs {comparison.label} {showNumber(comparison.value)}.{" "}
                  {comparison.formula?.status ?? "Hardcoded value"}. {comparison.formula?.detail}
                </p>}
              </>}
            </>}
          </div>
          <details>
            <summary className="cursor-pointer text-primary">Inspect calculated cells and hardcoded values</summary>
            <label className="mt-2 block">Model cell
              <CellInspector cells={data.cells} />
            </label>
          </details>
          <form className="space-y-2 border-t border-border-subtle pt-3" onSubmit={(event) => { event.preventDefault(); stress(); }}>
            <h3 className="font-semibold">Stress test</h3>
            <p className="text-muted">Choose a formula verified against saved Excel values. Try {STRESS_TRIALS.toLocaleString("en-US")} seeded, uniform draws inside the ranges you enter. Ranking varies one input at a time; the joint result varies all selected inputs.</p>
            {model.formulas.some((cell) => cell.inputs?.length) ? <fieldset disabled={Boolean(busy)} className="space-y-2">
              <legend className="sr-only">Stress test setup</legend>
              <label className="block">Conclusion cell
                <select className={control + " mt-1 block w-full"} value={output} onChange={(event) => {
                  setOutput(event.target.value);
                  setRanges({});
                  setResult(null);
                }}>
                  <option value="">Select a formula</option>
                  {model.formulas.filter((cell) => cell.inputs?.length).map((cell) =>
                    <option key={cell.key} value={cell.key}>{data.byKey.get(cell.key)?.label}: {showNumber(cell.value)}</option>)}
                </select>
              </label>
              {output && <>
                <div className="flex flex-wrap gap-2">
                  <label>Conclusion passes when the output is
                    <select className={control + " mt-1 block w-full"} value={direction} onChange={(event) => {
                      setDirection(event.target.value === "atMost" ? "atMost" : "atLeast");
                      setResult(null);
                    }}>
                      <option value="atLeast">At least</option><option value="atMost">At most</option>
                    </select>
                  </label>
                  <label>Threshold
                    <input type="number" step="any" className={control + " mt-1 block w-32"} value={threshold}
                      onChange={(event) => { setThreshold(event.target.value); setResult(null); }} />
                  </label>
                </div>
                <label className="block">Add an input range (up to {MAX_STRESS_INPUTS})
                  <select className={control + " mt-1 block w-full"} value="" disabled={Object.keys(ranges).length >= MAX_STRESS_INPUTS}
                    onChange={(event) => {
                      const key = event.target.value;
                      if (!key) return;
                      const baseline = String(data.byKey.get(key)?.value ?? "");
                      setRanges({ ...ranges, [key]: [baseline, baseline] });
                      setResult(null);
                    }}>
                    <option value="">Select an input cell</option>
                    {inputs.filter((key) => !ranges[key]).map((key) => <option key={key} value={key}>{data.byKey.get(key)?.label}</option>)}
                  </select>
                </label>
                {Object.entries(ranges).map(([key, bounds]) => {
                  const label = data.byKey.get(key)?.label ?? key;
                  return <fieldset key={key} className="flex flex-wrap items-end gap-2 rounded border border-border-subtle p-2">
                    <legend>{label} · hardcoded input</legend>
                    {(["Minimum", "Maximum"] as const).map((bound, index) => <label key={bound}>{bound}
                      <input type="number" step="any" aria-label={label + " " + bound.toLowerCase()} className={control + " mt-1 block w-28"} value={bounds[index]}
                        onChange={(event) => {
                          const pair: [string, string] = [...bounds];
                          pair[index] = event.target.value;
                          setRanges({ ...ranges, [key]: pair });
                          setResult(null);
                        }} />
                    </label>)}
                    <button type="button" className="p-1 text-primary underline" aria-label={"Remove range for " + label}
                      onClick={() => {
                        setRanges(Object.fromEntries(Object.entries(ranges).filter(([cell]) => cell !== key)));
                        setResult(null);
                      }}>Remove</button>
                  </fieldset>;
                })}
                <button className={control} disabled={!Object.keys(ranges).length}>Run stress test</button>
              </>}
            </fieldset> : <p>No supported formula with numeric inputs matches the saved Excel values.</p>}
          </form>
          {busy === "stress" && <p role="status">Running {STRESS_TRIALS.toLocaleString("en-US")} trials…</p>}
          {result && <div role="status" className="space-y-2">
            <p>Baseline: {showNumber(result.baseline)} ({result.baselinePasses ? "passes" : "does not pass"}). Joint result: {tally(result.joint, result.trials)}.</p>
            <p className="font-semibold">Inputs ranked by one-at-a-time flips</p>
            <ol className="list-decimal pl-5">
              {result.ranking.map((item) => <li key={item.key}>{data.byKey.get(item.key)?.label ?? cellName(item.key)}: {tally(item, result.trials)}</li>)}
            </ol>
          </div>}
        </>}
        {error && <p role="alert" className="text-accent">{error}</p>}
      </div>
    </details>
  );
}

function tally(item: { flips: number; invalid: number }, trials: number) {
  const valid = trials - item.invalid;
  return item.flips.toLocaleString("en-US") + "/" + valid.toLocaleString("en-US") + " valid trials flipped" +
    (item.invalid ? "; " + item.invalid + " could not be calculated" : "");
}

function CellInspector({ cells }: { cells: { key: string; label: string; cached?: number; value?: number; formula?: Model["formulas"][number] }[] }) {
  const [key, setKey] = useState("");
  const cell = cells.find((item) => item.key === key);
  return <>
    <select className={control + " mt-1 block w-full"} value={key} onChange={(event) => setKey(event.target.value)}>
      <option value="">Select a cell</option>
      {cells.map((item) => <option key={item.key} value={item.key}>{item.label} — {item.formula?.status ?? "hardcoded"}</option>)}
    </select>
    {cell && <span className="mt-2 block break-words text-muted">
      {cell.formula
        ? <>Recalculated {showNumber(cell.value)}; Excel cache {showNumber(cell.cached)}. {cell.formula.detail}{cell.formula.hardcoded && " Hardcoded numeric literal in formula."}</>
        : <>Hardcoded value: {showNumber(cell.value)}.</>}
    </span>}
  </>;
}
