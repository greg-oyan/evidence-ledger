import { posix } from "node:path";
import { XMLParser } from "fast-xml-parser";
import JSZip from "jszip";
import { getDocumentProxy } from "unpdf";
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

async function openOfficeFile(buffer: Uint8Array) {
  const zip = await JSZip.loadAsync(buffer);
  let remaining = maxXmlBytes;
  return {
    paths: Object.keys(zip.files),
    async read(path: string, optional = false): Promise<XmlNode[]> {
      const entry = zip.file(path);
      if (!entry && optional) return [];
      if (!entry) throw new Error("Missing Office document part.");
      const xml = await new Promise<string>((resolve, reject) => {
        const chunks: Uint8Array[] = [];
        const stream = entry.nodeStream();
        stream.on("data", (chunk: Uint8Array) => {
          remaining -= chunk.length;
          if (remaining < 0) {
            stream.pause();
            reject(new Error("Office document expands beyond the parsing limit."));
          } else chunks.push(chunk);
        });
        stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        stream.on("error", reject);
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
  const segments: Segment[] = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      const text = items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
      segments.push(labeled("page", i, text.trim()));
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
      if (pages.at(-1)?.trim()) pages.push("");
    }
    let text = "";
    for (const part of read(children(paragraph))) {
      if (part === null) pages.push("");
      else {
        text += part;
        pages[pages.length - 1] += part;
      }
    }
    pages[pages.length - 1] += "\n";
    paragraphs.push(text);
  }
  return pages.length > 1
    ? pages.map((text, i) => labeled("page", i + 1, text.trim()))
    : paragraphs.filter((text) => text.trim()).map((text, i) => labeled("paragraph", i + 1, text));
}

function numberedParts(paths: string[], pattern: RegExp) {
  return paths.flatMap((path) => {
    const match = pattern.exec(path);
    return match ? [{ path, number: Number(match[1]) }] : [];
  }).sort((a, b) => a.number - b.number);
}

async function parseSlides(office: Awaited<ReturnType<typeof openOfficeFile>>): Promise<Segment[]> {
  const segments: Segment[] = [];
  for (const { path, number } of numberedParts(office.paths, /^ppt\/slides\/slide(\d+)\.xml$/)) {
    const xml = await office.read(path);
    const text = Array.from(elements(xml, "p"), (p) => collectedText(children(p), "t")).join("\n").trim();
    segments.push(labeled("slide", number, text));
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
    return [Id, Target?.startsWith("/") ? Target.slice(1) : posix.join("xl", Target ?? "")];
  }));
  const worksheetPaths = numberedParts(office.paths, /^xl\/worksheets\/sheet(\d+)\.xml$/);
  const segments: Segment[] = [];
  for (const [index, sheet] of Array.from(elements(workbook, "sheet")).entries()) {
    const attrs = attributes(sheet);
    const relationship = Object.entries(attrs).find(([key]) => key.endsWith(":id"))?.[1];
    const path = relationship && targets.size ? targets.get(relationship) : worksheetPaths[index]?.path;
    if (!path || !/^xl\/worksheets\/[^/]+\.xml$/.test(path) || !attrs.name) continue;
    for (const cell of elements(await office.read(path), "c")) {
      const { r, t } = attributes(cell);
      const value = collectedText(children(cell), "v");
      const text = t === "s" && /^\d+$/.test(value) ? sharedStrings[Number(value)] ?? ""
        : t === "inlineStr" ? Array.from(elements(children(cell), "is"), (node) => spreadsheetText(children(node))).join("")
        : t === "b" ? value === "1" ? "TRUE" : value === "0" ? "FALSE" : ""
        : value;
      if (r && text.trim()) segments.push({ kind: "cell", label: `${attrs.name}!${r}`, text });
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
