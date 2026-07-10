// Prompt wording for the seven analysis passes. Full document goes in a
// stable prefix block on every pass (see pipeline.ts) so prompt caching can
// reuse it across passes.

import { CLAIM_TYPES } from "./schemas";

export const SYSTEM_PROMPT = `You are the analysis engine of Evidence Ledger, a tool that audits a pasted document for document reviewers. You perform one narrowly scoped analysis pass per request over the document provided in <document> tags.

Rules that apply to every pass:
- Respond with ONLY a single valid JSON object matching the schema requested in the instructions. No markdown fences, no commentary, no keys beyond the schema.
- Whenever you quote the document, copy the passage exactly, character for character, including punctuation and capitalization. Quotes are machine-verified by exact string match against the document; a passage that does not match exactly is discarded.
- Never invent content that is not in the document.`;

const NO_SELF_SUPPORT_RULE = `A claim's own source sentence, or a sentence that merely restates the claim, does NOT count as support. Support means independent corroboration elsewhere in the document: underlying data, a breakdown of the figure, a described mechanism, consistent numbers in another section, or concrete specifics that substantiate the claim.`;

export function extractPrompt(): string {
  return `PASS 1 - EXTRACT.

List the major claims the document makes. A major claim is an assertion a reviewer would want verified before making a decision: facts, figures, benefits, forecasts, causal statements, assumptions, and recommendations. Discard boilerplate: greetings, section headers, formatting, contact details, and filler with no decision content.

Be selective: extract each distinct assertion exactly once. Do not split one sentence into multiple near-identical claims, and do not create separate claims for restatements of the same fact elsewhere in the document - pick the primary statement. A document of a few pages typically yields 10 to 18 major claims; minor supporting detail belongs in support passes, not here.

For each claim provide:
- "id": "c1", "c2", ... in document order
- "claim": a concise one-sentence statement of the claim in your own words
- "source_sentence": the exact sentence (or minimal contiguous span) from the document where the claim is made, copied verbatim

Return JSON: {"claims": [{"id": string, "claim": string, "source_sentence": string}]}`;
}

export function extractRetryNote(failed: { id: string; source_sentence: string }[]): string {
  return `

IMPORTANT - RETRY: In your previous attempt, the following source_sentence values FAILED exact-match verification against the document (they were not found verbatim). Re-extract, and for these claims copy the source sentence exactly as it appears in the document, character for character:
${failed.map((f) => `- ${f.id}: ${JSON.stringify(f.source_sentence)}`).join("\n")}`;
}

export function classifyPrompt(claimsJson: string): string {
  return `PASS 2 - CLASSIFY.

Here are the claims extracted from the document:
${claimsJson}

Assign exactly one type to every claim id. Types:
- "Fact assertion": a checkable statement about the present or past.
- "Quantified benefit": a claimed benefit expressed with a number or measurable magnitude.
- "Forecast": a prediction about the future.
- "Causal claim": asserts that one thing causes or drives another.
- "Assumption": something taken as true without being established.
- "Recommendation": a proposed action or decision.
- "Opinion": a judgment or preference that cannot be verified either way.

Every claim id must appear exactly once. Return JSON: {"classifications": [{"id": string, "type": one of ${JSON.stringify(CLAIM_TYPES)}}]}`;
}

export function supportAPrompt(claimsJson: string): string {
  return `PASS 3 - SUPPORT SEARCH A (semantic).

Here are the claims extracted from the document:
${claimsJson}

For each claim, locate every passage in the document that supports it. Quote each passage verbatim. ${NO_SELF_SUPPORT_RULE}

Include every claim id in the results; use an empty "passages" array when you find no supporting passage. Return JSON: {"results": [{"id": string, "passages": string[]}]}`;
}

export function supportBPrompt(claimsJson: string): string {
  return `PASS 4 - SUPPORT SEARCH B (adversarial).

Here are the claims extracted from the document:
${claimsJson}

Assume support exists somewhere in this document for every one of these claims, and find it. You fail this pass if you miss any passage that supports a claim. Search exhaustively: check every section, table, figure description, and aside. Quote each supporting passage verbatim. ${NO_SELF_SUPPORT_RULE}

Include every claim id in the results; only after exhaustive search may a "passages" array be left empty. Return JSON: {"results": [{"id": string, "passages": string[]}]}`;
}

export function supportCPrompt(claimsJson: string): string {
  return `PASS 5 - SUPPORT SEARCH C (section sweep).

The following claims have no supporting passage found so far:
${claimsJson}

Walk the document section by section, in order. For each section, check it against every claim listed above and quote verbatim any passage in that section that supports a claim. ${NO_SELF_SUPPORT_RULE}

Include every claim id in the results; use an empty "passages" array when the sweep finds nothing. Return JSON: {"results": [{"id": string, "passages": string[]}]}`;
}

export function judgePrompt(dossierJson: string): string {
  return `PASS 6 - JUDGE AND CONTRADICT.

Here is the claim dossier: each claim with its type and the verified supporting passages found across three search passes (an empty list means three passes found nothing):
${dossierJson}

Task 1 - score every claim on these rubric fields, judging only from the document and the verified passages provided:
- "evidence_present": "yes" (the verified passages clearly establish the claim), "partial" (they partially establish it), or "none" (no verified passages).
- "support_directness": "direct" (passages state or demonstrate the claim itself), "adjacent" (passages relate to the claim but do not establish it), or "no".
- "quantified": true if the claim asserts a specific number or measurable magnitude.
- "forecast_dependent": true if the claim's truth depends on a future outcome.
- "assumptions": "stated" (the document states the assumptions behind the claim), "implied" (assumptions are recoverable but unstated), or "absent" (the claim rests on assumptions the document never surfaces).
- "decision_impact": "high" / "medium" / "low" - how much this claim being wrong would change a reviewer's decision, with "decision_impact_reason" as a one-line reason.
- "justification": one line explaining your evidence_present and support_directness scores.

Keep "decision_impact_reason" and "justification" terse - under 15 words each.

Task 2 - separately, hunt for internal contradictions anywhere in the document: places where the document disagrees with itself on a fact, figure, or commitment. For each contradiction, quote BOTH passages verbatim, list the ids of the claims involved (at least one), and explain the conflict in one line. Report only genuine conflicts; an empty array is the correct answer when the document is consistent.

Return JSON: {"scores": [{"id", "evidence_present", "support_directness", "quantified", "forecast_dependent", "assumptions", "decision_impact", "decision_impact_reason", "justification"}], "contradictions": [{"claim_ids": string[], "passage_a": string, "passage_b": string, "explanation": string}]}`;
}

export function citationRetryNote(failed: string[]): string {
  return `

IMPORTANT - RETRY: In your previous attempt, the following quoted passages FAILED exact-match verification against the document (they were not found verbatim). Redo the pass; every quote must be copied exactly as it appears in the document, character for character:
${failed.map((p) => `- ${JSON.stringify(p)}`).join("\n")}`;
}

export function reportPrompt(ledgerJson: string): string {
  return `PASS 7 - REPORT.

Here is the completed ledger: every claim with its type, rubric scores, and final status (statuses were assigned deterministically by code and are not yours to change):
${ledgerJson}

Produce:
1. "ranked_ids": every claim id, ranked by decision impact - the claims a reviewer must resolve first at the top. Order by: high impact before medium before low; within the same impact, statuses "Contradicted" and "No support found" before "Weakly supported" before the rest.
2. "reviewer_questions": for every claim whose status is "Contradicted", "No support found", or "Weakly supported", one question the reviewer can ask the document's author, phrased to be asked verbatim in a meeting - specific, neutral, answerable, and a single sentence.
3. "fragility_summary": a short plain-English paragraph (3-5 sentences) telling the reviewer how much of the document's case rests on claims that could not be corroborated, which decision-critical claims to press on, and what would most change the picture. Use hedged language for absences (e.g. "no supporting passage was found"); never use the words "unsupported", "false", or "lie".

Return JSON: {"ranked_ids": string[], "reviewer_questions": [{"id": string, "question": string}], "fragility_summary": string}`;
}

export function jsonRetryNote(validationError: string): string {
  return `

IMPORTANT - RETRY: Your previous response was not valid JSON matching the required schema. Validation error:
${validationError}
Respond again with ONLY a single valid JSON object matching the schema. No markdown fences, no commentary.`;
}

export const PASS_NAMES = [
  "Extract claims",
  "Classify claims",
  "Support search A (semantic)",
  "Support search B (adversarial)",
  "Support search C (section sweep)",
  "Judge and contradict",
  "Report",
] as const;
