import { XMLParser } from "fast-xml-parser";
import JSZip from "jszip";
import { getDocumentProxy } from "unpdf";
import { MAX_DOCUMENT_CHARS } from "./config";
import { buildPlainTextSegments, type ParsedDocument, type SourceSegment } from "./sourceSegments";

export { buildPlainTextSegments, findCitationInSegments } from "./sourceSegments";
export type { CitationLocation, ParsedDocument, SourceSegment } from "./sourceSegments";

type Segment = Pick<SourceSegment, "kind" | "label" | "text">;
type XmlNode = { [key: string]: XmlNode[] | Record<string, string> | string };
const formats = new Set(["pdf", "docx", "pptx", "xlsx", "txt"]);
const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseTagValue: false,
  trimValues: false,
});
const maxXmlBytes = 32 * 1024 * 1024;

export class ExtractedTextLimitError extends Error {
  constructor() {
    super(`The extracted text exceeds the ${MAX_DOCUMENT_CHARS.toLocaleString()}-character limit. Shorten the document and try again.`);
  }
}

function textLimit(limit = MAX_DOCUMENT_CHARS) {
  let length = 0;
  return (characters: number) => {
    length += characters;
    if (length > limit) throw new ExtractedTextLimitError();
  };
}

function segmentCollector() {
  const segments: Segment[] = [];
  const count = textLimit();
  return {
    segments,
    add(part: Segment) {
      count(part.text.length + (segments.length ? 2 : 0));
      segments.push(part);
    },
  };
}

async function openOfficeFile(buffer: Uint8Array) {
  const zip = await JSZip.loadAsync(buffer);
  let remaining = maxXmlBytes;
  return {
    paths: Object.keys(zip.files),
    has(path: string) { return Boolean(zip.file(path)); },
    async read(path: string, optional = false): Promise<XmlNode[]> {
      const entry = zip.file(path);
      if (!entry && optional) return [];
      if (!entry) throw new Error("Missing Office document part.");
      const xml = await new Promise<string>((resolve, reject) => {
        const chunks: string[] = [];
        const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
        const stream = (entry as JSZip.JSZipObject & {
          internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
        }).internalStream("uint8array");
        stream.on("data", (chunk: Uint8Array) => {
          remaining -= chunk.byteLength;
          if (remaining < 0) {
            stream.pause();
            reject(new Error("Office document expands beyond the parsing limit."));
          } else chunks.push(decoder.decode(chunk, { stream: true }));
        });
        stream.on("end", () => {
          chunks.push(decoder.decode());
          resolve(chunks.join(""));
        });
        stream.on("error", reject);
        stream.resume();
      });
      if (/<!DOCTYPE\b/i.test(xml)) throw new Error("Unsupported XML document type.");
      return xmlParser.parse(xml) as XmlNode[];
    },
  };
}

function tag(node: XmlNode): string {
  return Object.keys(node).find((key) => key !== ":@") ?? "";
}

function children(node: XmlNode): XmlNode[] {
  const value = node[tag(node)];
  return Array.isArray(value) ? value : [];
}

function attributes(node: XmlNode): Record<string, string> {
  return (node[":@"] ?? {}) as Record<string, string>;
}

function* elements(nodes: XmlNode[], name: string): Generator<XmlNode> {
  for (const node of nodes) {
    if (tag(node).split(":").at(-1) === name) yield node;
    else yield* elements(children(node), name);
  }
}

function textContent(node: XmlNode): string {
  return children(node).map((child) => child["#text"] ?? "").join("");
}

function collectedText(nodes: XmlNode[], name: string): string {
  return Array.from(elements(nodes, name), textContent).join("");
}

function labeled(kind: "page" | "slide" | "paragraph", number: number, text: string): Segment {
  return { kind, label: `${kind[0].toUpperCase()}${kind.slice(1)} ${number}`, text };
}

async function parsePdf(buffer: Uint8Array): Promise<Segment[]> {
  const pdf = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
  const { segments, add } = segmentCollector();
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      const count = textLimit(MAX_DOCUMENT_CHARS + 1024);
      let text = "";
      for (const item of items) {
        if (!("str" in item)) continue;
        count(item.str.length + Number(item.hasEOL));
        text += item.str + (item.hasEOL ? "\n" : "");
      }
      add(labeled("page", i, text.trim()));
      page.cleanup();
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
  return segments;
}

async function parseWord(office: Awaited<ReturnType<typeof openOfficeFile>>): Promise<Segment[]> {
  const xml = await office.read("word/document.xml");
  const paragraphs: string[] = [];
  const pages = [""];
  const count = textLimit(MAX_DOCUMENT_CHARS + 1024);
  function pageBreak() {
    count(2);
    pages.push("");
  }
  function* read(nodes: XmlNode[]): Generator<string | null> {
    for (const node of nodes) {
      const name = tag(node).split(":").at(-1);
      const attrs = attributes(node);
      if (name === "lastRenderedPageBreak" || (name === "br" && (attrs["w:type"] ?? attrs.type) === "page")) {
        yield null;
      } else if (name === "t") yield textContent(node);
      else if (name === "br" || name === "cr") yield "\n";
      else if (name === "tab") yield "\t";
      else yield* read(children(node));
    }
  }
  for (const paragraph of elements(xml, "p")) {
    const properties = Array.from(elements(children(paragraph), "pPr"))[0];
    if (properties && Array.from(elements(children(properties), "pageBreakBefore")).some((node) =>
      !["0", "false", "off"].includes(attributes(node)["w:val"] ?? attributes(node).val))) {
      if (pages.at(-1)?.trim()) pageBreak();
    }
    let text = "";
    for (const part of read(children(paragraph))) {
      if (part === null) pageBreak();
      else {
        count(part.length);
        text += part;
        pages[pages.length - 1] += part;
      }
    }
    count(1);
    pages[pages.length - 1] += "\n";
    if (text.trim()) paragraphs.push(text);
  }
  const { segments, add } = segmentCollector();
  if (pages.length > 1) pages.forEach((text, i) => add(labeled("page", i + 1, text.trim())));
  else paragraphs.forEach((text, i) => add(labeled("paragraph", i + 1, text)));
  return segments;
}

function numberedParts(paths: string[], pattern: RegExp) {
  return paths.flatMap((path) => {
    const match = pattern.exec(path);
    return match ? [{ path, number: Number(match[1]) }] : [];
  }).sort((a, b) => a.number - b.number);
}

function relationshipId(node: XmlNode): string | undefined {
  return Object.entries(attributes(node)).find(([key]) => key.endsWith(":id"))?.[1];
}

function officeTargetPath(root: "ppt" | "xl", target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts: string[] = [root];
  for (const part of target.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  return (parts.join("/") || ".") + (target.endsWith("/") ? "/" : "");
}

async function* slideParts(office: Awaited<ReturnType<typeof openOfficeFile>>) {
  const presentation = "ppt/presentation.xml";
  const relationships = "ppt/_rels/presentation.xml.rels";
  if (!office.has(presentation) || !office.has(relationships)) {
    yield* numberedParts(office.paths, /^ppt\/slides\/slide(\d+)\.xml$/);
    return;
  }
  const targets = new Map<string, string>();
  for (const node of elements(await office.read(relationships), "Relationship")) {
    const { Id, Target, Type, TargetMode } = attributes(node);
    if (Id && Target && (!Type || Type.endsWith("/slide")) && TargetMode !== "External") {
      targets.set(Id, officeTargetPath("ppt", Target));
    }
  }
  let number = 0;
  const root = (await office.read(presentation)).find((node) => tag(node).split(":").at(-1) === "presentation");
  if (!root) return;
  const prefix = tag(root).slice(0, -"presentation".length);
  const list = children(root).find((node) => tag(node) === `${prefix}sldIdLst`);
  if (!list) return;
  for (const slide of children(list)) {
    if (tag(slide) !== `${prefix}sldId`) continue;
    const id = relationshipId(slide);
    if (!id) continue;
    const path = targets.get(id);
    if (!path || !/^ppt\/slides\/[^/]+\.xml$/.test(path)) throw new Error("Missing PowerPoint slide relationship.");
    yield { path, number: ++number };
  }
}

async function parseSlides(office: Awaited<ReturnType<typeof openOfficeFile>>): Promise<Segment[]> {
  function* slideText(nodes: XmlNode[]): Generator<string> {
    for (const node of nodes) {
      const name = tag(node).split(":").at(-1);
      if (name === "t") yield textContent(node);
      else if (name === "br") yield "\n";
      else yield* slideText(children(node));
    }
  }
  const { segments, add } = segmentCollector();
  for await (const { path, number } of slideParts(office)) {
    const xml = await office.read(path);
    const count = textLimit(MAX_DOCUMENT_CHARS + 1024);
    let text = "";
    for (const paragraph of elements(xml, "p")) {
      for (const part of slideText(children(paragraph))) {
        count(part.length);
        text += part;
      }
      count(1);
      text += "\n";
    }
    add(labeled("slide", number, text.trim()));
  }
  return segments;
}

function spreadsheetText(nodes: XmlNode[]): string {
  return nodes.map((node) => {
    const name = tag(node).split(":").at(-1);
    return name === "t" ? textContent(node) : name === "r" ? spreadsheetText(children(node)) : "";
  }).join("");
}

async function parseWorkbook(office: Awaited<ReturnType<typeof openOfficeFile>>): Promise<Segment[]> {
  const workbook = await office.read("xl/workbook.xml");
  const relationships = await office.read("xl/_rels/workbook.xml.rels", true);
  const sharedStrings = Array.from(elements(await office.read("xl/sharedStrings.xml", true), "si"),
    (node) => spreadsheetText(children(node)));
  const targets = new Map(Array.from(elements(relationships, "Relationship"), (node) => {
    const { Id, Target } = attributes(node);
    return [Id, officeTargetPath("xl", Target ?? "")];
  }));
  const worksheetPaths = numberedParts(office.paths, /^xl\/worksheets\/sheet(\d+)\.xml$/);
  const { segments, add } = segmentCollector();
  let index = 0;
  for (const sheet of elements(workbook, "sheet")) {
    const attrs = attributes(sheet);
    const relationship = relationshipId(sheet);
    const fallbackPath = worksheetPaths[index++]?.path;
    const path = relationship && targets.size ? targets.get(relationship) : fallbackPath;
    if (!path || !/^xl\/worksheets\/[^/]+\.xml$/.test(path) || !attrs.name) continue;
    for (const cell of elements(await office.read(path), "c")) {
      const { r, t } = attributes(cell);
      const value = collectedText(children(cell), "v");
      const text = t === "s" && /^\d+$/.test(value) ? sharedStrings[Number(value)] ?? ""
        : t === "inlineStr" ? Array.from(elements(children(cell), "is"), (node) => spreadsheetText(children(node))).join("")
        : t === "b" ? value === "1" ? "TRUE" : value === "0" ? "FALSE" : ""
        : value;
      if (r && text.trim()) add({ kind: "cell", label: `${attrs.name}!${r}`, text });
    }
  }
  return segments;
}

export async function parseDocumentBuffer(buffer: Uint8Array, fileName: string): Promise<ParsedDocument> {
  const extension = /\.([^.]+)$/.exec(fileName)?.[1].toLowerCase();
  if (!extension || !formats.has(extension)) {
    throw new Error("Unsupported file format. Choose a PDF, DOCX, PPTX, XLSX, or TXT file.");
  }
  const format = extension as ParsedDocument["format"];
  if (format === "txt") {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    textLimit()(text.length);
    return { fileName, format, text, segments: buildPlainTextSegments(text), warnings: [] };
  }
  let parts: Segment[];
  if (format === "pdf") parts = await parsePdf(buffer);
  else {
    const office = await openOfficeFile(buffer);
    parts = await (format === "docx" ? parseWord(office) : format === "pptx" ? parseSlides(office) : parseWorkbook(office));
  }
  const warnings = format === "pdf" && parts.some((part) => !part.text)
    ? ["Some PDF pages have no selectable text. Scanned images are not read."]
    : [];
  let offset = 0;
  const segments = parts.map((part, index): SourceSegment => {
    const segment = { ...part, id: `${part.kind}-${index + 1}`, startOffset: offset, endOffset: offset + part.text.length };
    offset = segment.endOffset + 2;
    return segment;
  });
  return { fileName, format, text: segments.map((part) => part.text).join("\n\n"), segments, warnings };
}
