import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createFormulaEngine } from "../formulaEngine";
import { numbersInDocument } from "../modelNumbers";
import { runStress } from "../modelStress";
import { readWorkbook } from "../workbookReader";

const load = async (name: string) => readWorkbook(await readFile("src/lib/fixtures/" + name));

describe("local workbook model", () => {
  it.each([
    ["excel-formula-eval.xlsx", [["SHEET1!D1", 6.75]]],
    ["excel-simple-normal.xlsx", [["SHEET NUMBER 2!A7", 10], ["SHEET NUMBER 2!C7", 3]]],
  ] as const)("recalculates all formulas to the independently saved Excel values in %s", async (name, expected) => {
    const results = createFormulaEngine(await load(name)).recalculate();
    expect(results.map(({ key, value }) => [key, value])).toEqual(expected);
    expect(results.map(({ status }) => status)).toEqual(expected.map(() => "matches Excel cache"));
  });

  it("flags embedded hardcodes, cache mismatches, unsupported formulas, and cycles", () => {
    const engine = createFormulaEngine({ sheets: ["Main", "Other Tab"], cells: [
      { sheet: "Other Tab", address: "A1", value: 12 },
      { sheet: "Main", address: "A1", value: 7, formula: "'Other Tab'!$A$1*50%" },
      { sheet: "Main", address: "A2", value: 7, formula: "RAND()" },
      { sheet: "Main", address: "A3", value: 7, formula: "A4" },
      { sheet: "Main", address: "A4", value: 7, formula: "A3" },
    ] });
    expect(engine.recalculate()).toMatchObject([
      { key: "MAIN!A1", value: 6, hardcoded: true, status: "differs from Excel cache" },
      { key: "MAIN!A2", status: "not recalculated" },
      { key: "MAIN!A3", status: "not recalculated", detail: "Circular formula reference." },
      { key: "MAIN!A4", status: "not recalculated", detail: "Circular formula reference." },
    ]);
    expect(() => runStress(engine, { output: "MAIN!A1", threshold: 6, direction: "atLeast",
      ranges: [{ key: "OTHER TAB!A1", min: 0, max: 20 }] })).toThrow("match the saved Excel values");
  });

  it("finds document quantities without treating cell references as quantities", () => {
    expect(numbersInDocument("Cells A11 and B2: 6.75 or 6,000; $2.5 million, −7% and .5.").numbers
      .map(({ token, value }) => [token, value])).toEqual([
      ["6.75", 6.75], ["6,000", 6000], ["$2.5 million", 2500000], ["−7%", -0.07], [".5", 0.5],
    ]);
  });

  it("reads a complete parenthesized accounting amount as negative", () => {
    expect(numbersInDocument("Loss ($2.5 million), adjustment ( 1,200 ), change (−8%), unfinished (9.").numbers
      .map(({ token, value }) => [token, value])).toEqual([
      ["($2.5 million)", -2500000], ["( 1,200 )", -1200], ["(−8%)", -0.08], ["9", 9],
    ]);
  });

  it.each([
    ["(+8%)", 0.08],
    ["(-3)", -3],
    ["($2.5 million)", -2500000],
  ])("honors an explicit sign before applying the accounting rule to %s", (token, value) => {
    expect(numbersInDocument(token).numbers).toEqual([{ token, value, offset: 0, context: token }]);
  });

  it("attaches a percent sign only to a figure on the same line", () => {
    expect(numbersInDocument("15\n% change; 20\r\n% annual; 30\u2028% growth; 25%; 50 %; 75\u00a0%").numbers
      .map(({ value }) => value)).toEqual([15, 20, 30, 0.25, 0.5, 0.75]);
  });

  it("ranks assumptions by seeded one-at-a-time reversals and tracks joint outcomes", async () => {
    const engine = createFormulaEngine(await load("excel-formula-eval.xlsx"));
    const settings = { output: "SHEET1!D1", threshold: 6, direction: "atLeast" as const,
      ranges: [{ key: "SHEET1!A1", min: 0, max: 0 }, { key: "SHEET1!B1", min: 2.5, max: 2.5 }] };
    const expected = {
      baseline: 6.75, baselinePasses: true, trials: 3000, joint: { flips: 3000, invalid: 0 },
      ranking: [{ key: "SHEET1!A1", flips: 3000, invalid: 0 }, { key: "SHEET1!B1", flips: 0, invalid: 0 }],
    };
    expect(runStress(engine, settings)).toEqual(expected);
    expect(runStress(engine, settings)).toEqual(expected);
  });

  it("treats floating-point noise at an inclusive threshold the same in the baseline and every trial", () => {
    const engine = createFormulaEngine({ sheets: ["Model"], cells: [
      { sheet: "Model", address: "A1", value: 0.1 },
      { sheet: "Model", address: "A2", value: 0.2 },
      { sheet: "Model", address: "A3", value: 0.3, formula: "A1+A2" },
    ] });
    const settings = { output: "MODEL!A3", threshold: 0.3, direction: "atMost" as const };
    expect(runStress(engine, { ...settings, ranges: [{ key: "MODEL!A1", min: 0.1, max: 0.1 }] }))
      .toMatchObject({ baselinePasses: true, joint: { flips: 0 } });
    expect(runStress(engine, { ...settings, ranges: [{ key: "MODEL!A1", min: 0.2, max: 0.2 }] }))
      .toMatchObject({ baselinePasses: true, joint: { flips: 3000 } });
  });
});
