import { normalizeForMatch } from "./verifier";

export type SourceSegment = {
  id: string;
  kind: "page" | "slide" | "cell" | "paragraph";
  label: string;
  text: string;
  startOffset: number;
  endOffset: number;
};

export type ParsedDocument = {
  fileName: string;
  format: "pdf" | "docx" | "pptx" | "xlsx" | "txt";
  text: string;
  segments: SourceSegment[];
  warnings: string[];
};

export type CitationLocation = {
  segment: SourceSegment;
  matchStart: number;
  matchEnd: number;
};

export function buildPlainTextSegments(text: string): SourceSegment[] {
  const segments: SourceSegment[] = [];
  let startOffset = 0;
  function add(endOffset: number) {
    const paragraph = text.slice(startOffset, endOffset);
    if (!paragraph.trim()) return;
    const number = segments.length + 1;
    segments.push({ id: `paragraph-${number}`, kind: "paragraph", label: `Paragraph ${number}`,
      text: paragraph, startOffset, endOffset });
  }
  for (const separator of text.matchAll(/(?:\r\n|\r(?!\n)|(?<!\r)\n)[\t ]*(?:\r\n|\r(?!\n)|(?<!\r)\n)/g)) {
    add(separator.index);
    startOffset = separator.index + separator[0].length;
  }
  add(text.length);
  return segments;
}

export function findCitationInSegments(citation: string, segments: SourceSegment[]): CitationLocation | null {
  const needle = normalizeForMatch(citation);
  if (!needle) return null;
  for (const segment of segments) {
    const start = normalizeForMatch(segment.text).indexOf(needle);
    if (start < 0) continue;
    let normalizedOffset = 0;
    let matchStart = 0;
    const trimmed = segment.text.trim();
    const leading = segment.text.length - segment.text.trimStart().length;
    for (const token of trimmed.matchAll(/\s+|[^\s]/g)) {
      const next = normalizedOffset + (token[0].trim() ? normalizeForMatch(token[0]).length : 1);
      if (normalizedOffset <= start && start < next) matchStart = leading + token.index;
      if (next >= start + needle.length) {
        return { segment, matchStart, matchEnd: leading + token.index + token[0].length };
      }
      normalizedOffset = next;
    }
  }
  return null;
}
