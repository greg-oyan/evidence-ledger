import { XMLParser } from "fast-xml-parser";
import JSZip from "jszip";
import { MAX_MODEL_BYTES, cellKey, type ModelCell, type WorkbookModel } from "./workbookModel";
const MAX_XML_BYTES = 16 * 1024 * 1024;
const MAX_CELLS = 10_000;

type Xml = Record<string, unknown>;
const array = <T>(items: T | T[] | undefined): T[] => items === undefined ? [] : Array.isArray(items) ? items : [items];
const record = (value: unknown): Xml => typeof value === "object" && value !== null ? value as Xml : {};
const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: false });
const numberPattern = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export async function readWorkbook(buffer: ArrayBuffer | Uint8Array): Promise<WorkbookModel> {
  if (buffer.byteLength > MAX_MODEL_BYTES) throw new Error("Choose an .xlsx model under 5 MB.");
  const zip = await JSZip.loadAsync(buffer);
  let remaining = MAX_XML_BYTES;
  async function read(path: string): Promise<Xml> {
    const file = zip.file(path) as (JSZip.JSZipObject & {
      internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
    }) | null;
    if (!file) throw new Error("The workbook is missing an Excel worksheet or manifest.");
    const stream = file.internalStream("uint8array");
    const decoder = new TextDecoder();
    const xml = await new Promise<string>((resolve, reject) => {
      let output = "";
      stream.on("data", (chunk) => {
        remaining -= chunk.length;
        if (remaining < 0) {
          stream.pause();
          reject(new Error("The workbook expands beyond the parsing limit."));
        } else output += decoder.decode(chunk, { stream: true });
      }).on("end", () => resolve(output + decoder.decode())).on("error", reject).resume();
    });
    if (/<!DOCTYPE\b/i.test(xml)) throw new Error("Unsupported workbook XML.");
    return parser.parse(xml) as Xml;
  }
  const manifest = await read("xl/workbook.xml");
  const calculation = record(record(manifest.workbook).calcPr);
  if (["0", "false"].includes(String(calculation["@_fullPrecision"]))) {
    throw new Error("Models calculated at displayed precision are not supported.");
  }
  const relationships = await read("xl/_rels/workbook.xml.rels");
  const targets = new Map(array(record(relationships.Relationships).Relationship).map((entry) => {
    const { "@_Id": id, "@_Target": target, "@_TargetMode": mode } = record(entry);
    return [id, mode === "External" || typeof target !== "string" ? "" :
      target.startsWith("/") ? target.slice(1) : "xl/" + target];
  }));
  const sheets: string[] = [];
  const cells: ModelCell[] = [];
  const seen = new Set<string>();
  for (const entry of array(record(record(manifest.workbook).sheets).sheet)) {
    const { "@_name": sheet, "@_r:id": id } = record(entry);
    const path = targets.get(id);
    if (typeof sheet !== "string" || !path || !/^xl\/worksheets\/[^/]+\.xml$/.test(path) ||
      sheets.some((name) => name.toUpperCase() === sheet.toUpperCase())) continue;
    sheets.push(sheet);
    const { worksheet } = await read(path);
    for (const row of array(record(record(worksheet).sheetData).row)) {
      for (const entry of array(record(row).c)) {
        const { "@_r": address, "@_t": type, v, f } = record(entry);
        if (typeof address !== "string" || !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(address)) continue;
        const key = cellKey(sheet, address);
        if (seen.has(key)) throw new Error("The workbook contains duplicate cell addresses.");
        seen.add(key);
        if (seen.size > MAX_CELLS) throw new Error("Use a model with at most 10,000 cells.");
        const raw = typeof v === "string" ? v.trim() : "";
        const value = (type === "n" || !type) && numberPattern.test(raw) && Number.isFinite(Number(raw))
          ? Number(raw) : undefined;
        const formula = typeof f === "string" ? f : record(f)["#text"];
        if (f !== undefined) {
          const kind = record(f)["@_t"];
          if (kind === "array" || kind === "dataTable") throw new Error("Array formulas and Excel data tables are not supported.");
          cells.push({ sheet, address, value, formula: typeof formula === "string" ? formula.trim() : "",
            unsupported: Boolean(kind && kind !== "normal") || Boolean(type && type !== "n") });
        } else if (value !== undefined || v !== undefined || type === "inlineStr") {
          cells.push({ sheet, address, value, error: type === "e" || type === "b" });
        }
      }
    }
  }
  if (!sheets.length) throw new Error("No readable .xlsx worksheets were found.");
  return { sheets, cells };
}
