// Deterministic citation verifier. Every citation rendered in the UI must
// pass this check against the raw pasted document. No model involvement.
//
// Matching policy:
// - Whitespace: all runs of whitespace (spaces, tabs, newlines, NBSP) collapse
//   to a single space; leading/trailing whitespace is trimmed.
// - Unicode punctuation: common typographic variants are folded to their ASCII
//   equivalents on BOTH sides before matching (curly quotes -> straight quotes,
//   en/em/minus dashes -> hyphen, ellipsis char -> "..."). Models frequently
//   normalize quotes when copying text; treating these variants as equivalent
//   avoids rejecting citations that are verbatim in every other respect.
// - Everything else is an exact, case-sensitive substring match. Paraphrases
//   and partial overlaps fail.

const PUNCTUATION_FOLDS: ReadonlyArray<[RegExp, string]> = [
  [/[‘’‚‛′]/g, "'"], // curly/low/prime single quotes
  [/[“”„‟″]/g, '"'], // curly/low/prime double quotes
  [/[‐‑‒–—―−]/g, "-"], // hyphen/dash/minus variants
  [/…/g, "..."], // horizontal ellipsis
];

export function normalizeForMatch(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PUNCTUATION_FOLDS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s+/g, " ").trim();
}

export function verifyCitation(citation: string, document: string): boolean {
  const needle = normalizeForMatch(citation);
  if (needle.length === 0) return false;
  return normalizeForMatch(document).includes(needle);
}

export interface VerifierStats {
  checked: number;
  passed: number;
  failedFirstAttempt: number;
  recoveredOnRetry: number;
  droppedAfterRetry: number;
}

export function emptyVerifierStats(): VerifierStats {
  return {
    checked: 0,
    passed: 0,
    failedFirstAttempt: 0,
    recoveredOnRetry: 0,
    droppedAfterRetry: 0,
  };
}
