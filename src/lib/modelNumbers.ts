export type DocumentNumber = { token: string; value: number; offset: number; context: string };

export function numbersInDocument(document: string): { numbers: DocumentNumber[]; truncated: boolean } {
  const pattern = /(?<![\w.,])(?:[-−+]?\s?[$€£]?\s?)(?:\d{1,3}(?:,\d{3})+|\d+|\.\d+)(?:\.\d+)?(?:e[+-]?\d+)?(?:\s*(?:thousand|million|billion|trillion|%))?(?![\w]|\.\d|,\d)/gi;
  const numbers: DocumentNumber[] = [];
  for (const match of document.matchAll(pattern)) {
    if (numbers.length === 200) return { numbers, truncated: true };
    const token = match[0].trim();
    const normalized = token.toLowerCase().replace(/[$€£,\s]/g, "").replace("−", "-");
    const scale = /(?:thousand|million|billion|trillion|%)$/.exec(normalized)?.[0];
    const multiplier = scale ? ({ thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12, "%": 0.01 })[scale]! : 1;
    const value = Number(scale ? normalized.slice(0, -scale.length) : normalized) * multiplier;
    if (!Number.isFinite(value)) continue;
    const offset = match.index;
    const start = Math.max(0, offset - 45);
    const end = Math.min(document.length, offset + match[0].length + 45);
    const context = (start ? "…" : "") + document.slice(start, end).trim() + (end < document.length ? "…" : "");
    numbers.push({ token, value, offset, context });
  }
  return { numbers, truncated: false };
}
