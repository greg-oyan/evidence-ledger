import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import {
  estimateAuditInputTokens,
  maxOutputTokensWithinBudget,
} from "./budget";
import {
  AUDIT_TOKEN_BUDGET,
  CACHE_READ_MULTIPLIER,
  CACHE_WRITE_MULTIPLIER,
  INPUT_PRICE_PER_MTOK,
  MAX_TOKENS_PER_PASS,
  MODEL,
  OUTPUT_PRICE_PER_MTOK,
  RUBRIC_VERSION,
} from "./config";
import {
  citationRetryNote,
  classifyPrompt,
  extractPrompt,
  extractRetryNote,
  judgePrompt,
  jsonRetryNote,
  PASS_NAMES,
  reportPrompt,
  supportAPrompt,
  supportBPrompt,
  supportCPrompt,
  SYSTEM_PROMPT,
} from "./prompts";
import {
  ClassifyOutputSchema,
  ExtractOutputSchema,
  JudgeOutputSchema,
  ReportOutputSchema,
  SupportOutputSchema,
  type ClaimType,
  type ContradictionDetail,
  type DerivedStatus,
  type JudgeOutput,
  type LedgerClaim,
  type LedgerReport,
} from "./schemas";
import { deriveStatus, type StatusInputs } from "./status";
import { emptyVerifierStats, normalizeForMatch, verifyCitation } from "./verifier";

export class PipelineError extends Error {
  constructor(
    message: string,
    readonly pass: number,
  ) {
    super(message);
    this.name = "PipelineError";
  }
}

export class BudgetExceededError extends PipelineError {
  constructor(message: string, pass: number) {
    super(message, pass);
    this.name = "BudgetExceededError";
  }
}

export type AuditBudget = { tokensUsed: number };

export type ProgressCallback = (event: {
  pass: number;
  name: string;
  state: "start" | "done";
}) => void;

interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

const FLAGGED_STATUSES: DerivedStatus[] = [
  "Contradicted",
  "No support found",
  "Weakly supported",
];

const IMPACT_ORDER = { high: 0, medium: 1, low: 2 } as const;
const SEVERITY_ORDER: Record<DerivedStatus, number> = {
  Contradicted: 0,
  "No support found": 1,
  "Weakly supported": 2,
  Supported: 3,
  "Opinion (not scoreable)": 4,
};

export function resolveClaimStatus(
  inputs: StatusInputs & { quantified: boolean; verifiedPassageCount: number },
) {
  const evidencePresent: StatusInputs["evidencePresent"] =
    inputs.verifiedPassageCount === 0 ||
    (inputs.quantified && inputs.supportDirectness !== "direct")
      ? "none"
      : inputs.evidencePresent === "none"
        ? "partial"
        : inputs.evidencePresent;
  const status = deriveStatus({ ...inputs, evidencePresent });
  return { evidencePresent, status, absence: status === "No support found" };
}

export interface AuditModel {
  id: string;
  inputPricePerMtok: number;
  outputPricePerMtok: number;
}

const DEFAULT_AUDIT_MODEL: AuditModel = {
  id: MODEL,
  inputPricePerMtok: INPUT_PRICE_PER_MTOK,
  outputPricePerMtok: OUTPUT_PRICE_PER_MTOK,
};

export function assertAuditPreflight(document: string): void {
  const estimatedInputTokens = estimateAuditInputTokens(document.length);
  if (estimatedInputTokens > AUDIT_TOKEN_BUDGET) {
    throw new BudgetExceededError(
      `This document is too large to audit within the ${AUDIT_TOKEN_BUDGET.toLocaleString()}-token budget (estimated ${estimatedInputTokens.toLocaleString()} input tokens across seven passes). Please shorten the document.`,
      0,
    );
  }
}

export async function runAudit(
  document: string,
  onProgress: ProgressCallback,
  model: AuditModel = DEFAULT_AUDIT_MODEL,
  budget: AuditBudget = { tokensUsed: 0 },
): Promise<LedgerReport> {
  const started = Date.now();

  // The route also runs this before consuming a payment. Keep the check here
  // for direct callers such as the eval and fixture tools.
  assertAuditPreflight(document);

  const client = new Anthropic();
  const cachingEnabled = process.env.DISABLE_PROMPT_CACHE !== "1";
  const usage: UsageTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
  };
  const passUsage = new Map<
    number,
    { input: number; output: number; cacheCreation: number; cacheRead: number }
  >();
  const stats = emptyVerifierStats();
  const warnings: string[] = [];
  const warn = (message: string) => {
    warnings.push(message);
    console.warn(`[evidence-ledger] ${message}`);
  };

  async function callModel(instruction: string, pass: number): Promise<string> {
    // The document is a stable prefix (identical system prompt + document
    // block on every pass) with the cache breakpoint on the document, so
    // passes 2-7 read the prefix from cache; only the per-pass instruction
    // after the breakpoint varies.
    const messages: Anthropic.MessageParam[] = [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `<document>\n${document}\n</document>`,
            ...(cachingEnabled
              ? { cache_control: { type: "ephemeral" as const } }
              : {}),
          },
          { type: "text", text: instruction },
        ],
      },
    ];

    let countedInputTokens: number;
    try {
      const count = await client.messages.countTokens({
        model: model.id,
        system: SYSTEM_PROMPT,
        messages,
      });
      countedInputTokens = count.input_tokens;
    } catch {
      throw new PipelineError(
        "The model service could not validate this pass against the audit token budget.",
        pass,
      );
    }

    const maxTokens = maxOutputTokensWithinBudget({
      tokensUsed: budget.tokensUsed,
      countedInputTokens,
    });
    if (maxTokens < 1) {
      throw new BudgetExceededError(
        `This audit reached its ${AUDIT_TOKEN_BUDGET.toLocaleString()}-token budget before pass ${pass} could start. No additional model call was made.`,
        pass,
      );
    }

    let response: Anthropic.Message;
    try {
      response = await client.messages.create({
        model: model.id,
        max_tokens: maxTokens,
        system: SYSTEM_PROMPT,
        messages,
      });
    } catch {
      throw new PipelineError("The model service did not complete this pass.", pass);
    }
    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    usage.cacheCreationTokens += response.usage.cache_creation_input_tokens ?? 0;
    usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    budget.tokensUsed += response.usage.input_tokens + response.usage.output_tokens +
      (response.usage.cache_creation_input_tokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0);
    const pu = passUsage.get(pass) ?? {
      input: 0,
      output: 0,
      cacheCreation: 0,
      cacheRead: 0,
    };
    pu.input += response.usage.input_tokens;
    pu.output += response.usage.output_tokens;
    pu.cacheCreation += response.usage.cache_creation_input_tokens ?? 0;
    pu.cacheRead += response.usage.cache_read_input_tokens ?? 0;
    passUsage.set(pass, pu);
    // Hard cap: an audit that exceeds its total token budget stops cleanly.
    if (budget.tokensUsed > AUDIT_TOKEN_BUDGET) {
      throw new BudgetExceededError(
        `This audit reached its ${AUDIT_TOKEN_BUDGET.toLocaleString()}-token budget and was stopped to control costs.`,
        pass,
      );
    }
    if (response.stop_reason === "max_tokens") {
      if (maxTokens < MAX_TOKENS_PER_PASS) {
        throw new BudgetExceededError(`This audit reached its ${AUDIT_TOKEN_BUDGET.toLocaleString()}-token budget during pass ${pass}.`, pass);
      }
      throw new PipelineError(`Pass output exceeded the ${MAX_TOKENS_PER_PASS}-token limit.`, pass);
    }
    const text = response.content.find((b) => b.type === "text");
    if (!text) {
      throw new PipelineError("Model returned no text content.", pass);
    }
    return text.text;
  }

  // Runs one pass with the JSON-validity contract: a response failing
  // JSON.parse or zod validation retries exactly once with the validation
  // error appended, then fails loudly.
  async function runValidatedPass<S extends z.ZodTypeAny>(
    pass: number,
    schema: S,
    instruction: string,
  ): Promise<z.infer<S>> {
    const attempt = async (inst: string): Promise<z.infer<S> | { error: string }> => {
      const raw = await callModel(inst, pass);
      const stripped = raw
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
      let parsed: unknown;
      try {
        parsed = JSON.parse(stripped);
      } catch (err) {
        return { error: `Not parseable as JSON: ${err instanceof Error ? err.message : err}` };
      }
      const result = schema.safeParse(parsed);
      if (!result.success) {
        return { error: result.error.message };
      }
      return result.data;
    };

    const first = await attempt(instruction);
    if (!(typeof first === "object" && first !== null && "error" in first)) return first;
    warn(`Pass ${pass} returned invalid JSON; retrying once.`);
    const second = await attempt(instruction + jsonRetryNote(first.error));
    if (!(typeof second === "object" && second !== null && "error" in second)) return second;
    throw new PipelineError(
      `Pass ${pass} (${PASS_NAMES[pass - 1]}) returned invalid JSON twice. Last validation error: ${second.error}`,
      pass,
    );
  }

  const progress = async <T>(pass: number, body: () => Promise<T>): Promise<T> => {
    onProgress({ pass, name: PASS_NAMES[pass - 1], state: "start" });
    const out = await body();
    onProgress({ pass, name: PASS_NAMES[pass - 1], state: "done" });
    return out;
  };

  // -------------------------------------------------------------------------
  // Pass 1: Extract. Every source_sentence must verify; failures retry the
  // pass once with the failures explained, then the claim is dropped.
  // -------------------------------------------------------------------------
  const claims = await progress(1, async () => {
    let out = await runValidatedPass(1, ExtractOutputSchema, extractPrompt());
    stats.checked += out.claims.length;
    let failed = out.claims.filter((c) => !verifyCitation(c.source_sentence, document));
    stats.passed += out.claims.length - failed.length;
    if (failed.length > 0) {
      stats.failedFirstAttempt += failed.length;
      warn(`Extract: ${failed.length} source sentence(s) failed verification; retrying pass.`);
      out = await runValidatedPass(
        1,
        ExtractOutputSchema,
        extractPrompt() + extractRetryNote(failed),
      );
      failed = out.claims.filter((c) => !verifyCitation(c.source_sentence, document));
      stats.recoveredOnRetry += Math.max(0, stats.failedFirstAttempt - failed.length);
      for (const f of failed) {
        stats.droppedAfterRetry += 1;
        warn(`Extract: dropping claim ${f.id} - source sentence failed verification twice.`);
      }
    }
    const seen = new Set<string>();
    const verified = out.claims.filter((c) => {
      if (seen.has(c.id) || !verifyCitation(c.source_sentence, document)) return false;
      seen.add(c.id);
      return true;
    });
    if (verified.length === 0) {
      throw new PipelineError("No claims survived extraction and verification.", 1);
    }
    return verified;
  });

  const claimsJson = JSON.stringify(
    claims.map((c) => ({ id: c.id, claim: c.claim, source_sentence: c.source_sentence })),
    null,
    2,
  );

  // -------------------------------------------------------------------------
  // Pass 2: Classify. Claims left unclassified after one retry are dropped.
  // -------------------------------------------------------------------------
  const typeById = await progress(2, async () => {
    const collect = (out: { classifications: { id: string; type: ClaimType }[] }) => {
      const map = new Map<string, ClaimType>();
      for (const c of out.classifications) {
        if (claims.some((cl) => cl.id === c.id)) map.set(c.id, c.type);
      }
      return map;
    };
    const map = collect(
      await runValidatedPass(2, ClassifyOutputSchema, classifyPrompt(claimsJson)),
    );
    let missing = claims.filter((c) => !map.has(c.id));
    if (missing.length > 0) {
      warn(`Classify: ${missing.length} claim(s) missing a type; retrying pass.`);
      const retry = collect(
        await runValidatedPass(
          2,
          ClassifyOutputSchema,
          classifyPrompt(claimsJson) +
            jsonRetryNote(
              `Missing classifications for claim ids: ${missing.map((c) => c.id).join(", ")}. Every claim id must appear exactly once.`,
            ),
        ),
      );
      for (const [id, type] of retry) if (!map.has(id)) map.set(id, type);
      missing = claims.filter((c) => !map.has(c.id));
      for (const m of missing) {
        warn(`Classify: dropping claim ${m.id} - no classification after retry.`);
      }
    }
    return map;
  });

  const scoredClaims = claims.filter((c) => typeById.has(c.id));

  // -------------------------------------------------------------------------
  // Passes 3-5: Support searches. Passages are verified citations; a pass
  // with failing citations retries once, then failing passages are dropped
  // (the claim itself stays - a bad quote must not manufacture an absence).
  // -------------------------------------------------------------------------
  const sourceByClaim = new Map(
    scoredClaims.map((c) => [c.id, normalizeForMatch(c.source_sentence)]),
  );

  const runSupportPass = async (
    pass: number,
    buildInstruction: () => string,
  ): Promise<Map<string, string[]>> => {
    const verifyOut = (out: { results: { id: string; passages: string[] }[] }) => {
      const verified = new Map<string, string[]>();
      const failedCitations: string[] = [];
      for (const r of out.results) {
        if (!sourceByClaim.has(r.id)) continue;
        const kept: string[] = [];
        for (const p of r.passages) {
          stats.checked += 1;
          if (!verifyCitation(p, document)) {
            failedCitations.push(p);
            continue;
          }
          stats.passed += 1;
          // Enforce the no-self-support rule deterministically.
          if (normalizeForMatch(p) === sourceByClaim.get(r.id)) continue;
          kept.push(p);
        }
        verified.set(r.id, kept);
      }
      return { verified, failedCitations };
    };

    const firstAttempt = verifyOut(
      await runValidatedPass(pass, SupportOutputSchema, buildInstruction()),
    );
    let verified = firstAttempt.verified;
    const failedCitations = firstAttempt.failedCitations;
    if (failedCitations.length > 0) {
      stats.failedFirstAttempt += failedCitations.length;
      warn(
        `Support pass ${pass}: ${failedCitations.length} passage(s) failed verification; retrying pass.`,
      );
      const retry = verifyOut(
        await runValidatedPass(
          pass,
          SupportOutputSchema,
          buildInstruction() + citationRetryNote(failedCitations),
        ),
      );
      stats.recoveredOnRetry += Math.max(
        0,
        failedCitations.length - retry.failedCitations.length,
      );
      stats.droppedAfterRetry += retry.failedCitations.length;
      if (retry.failedCitations.length > 0) {
        warn(
          `Support pass ${pass}: dropping ${retry.failedCitations.length} passage(s) that failed verification twice.`,
        );
      }
      verified = retry.verified;
    }
    return verified;
  };

  const supportA = await progress(3, () => runSupportPass(3, () => supportAPrompt(claimsJson)));
  const supportB = await progress(4, () => runSupportPass(4, () => supportBPrompt(claimsJson)));
  const supportC = await progress(5, () => runSupportPass(5, () => supportCPrompt(claimsJson)));

  const supportByClaim = new Map<string, string[]>();
  for (const c of scoredClaims) {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const support of [supportA, supportB, supportC]) {
      for (const passage of support.get(c.id) ?? []) {
        const key = normalizeForMatch(passage);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(passage);
      }
    }
    supportByClaim.set(c.id, merged);
  }

  // -------------------------------------------------------------------------
  // Pass 6: Judge and contradict. Contradiction citations are verified with
  // the same retry-once-then-drop rule.
  // -------------------------------------------------------------------------
  const dossierJson = JSON.stringify(
    scoredClaims.map((c) => ({
      id: c.id,
      claim: c.claim,
      source_sentence: c.source_sentence,
      type: typeById.get(c.id),
      verified_support_passages: supportByClaim.get(c.id) ?? [],
    })),
    null,
    2,
  );

  const { scoreById, contradictions } = await progress(6, async () => {
    const evaluate = (out: JudgeOutput) => {
      const scores = new Map(
        out.scores
          .filter((s) => scoredClaims.some((c) => c.id === s.id))
          .map((s) => [s.id, s]),
      );
      const failedCitations: string[] = [];
      const kept: JudgeOutput["contradictions"] = [];
      for (const con of out.contradictions) {
        stats.checked += 2;
        const okA = verifyCitation(con.passage_a, document);
        const okB = verifyCitation(con.passage_b, document);
        if (okA) stats.passed += 1;
        else failedCitations.push(con.passage_a);
        if (okB) stats.passed += 1;
        else failedCitations.push(con.passage_b);
        if (okA && okB) kept.push(con);
      }
      const missing = scoredClaims.filter((c) => !scores.has(c.id));
      return { scores, kept, failedCitations, missing };
    };

    let evaln = evaluate(await runValidatedPass(6, JudgeOutputSchema, judgePrompt(dossierJson)));
    if (evaln.failedCitations.length > 0 || evaln.missing.length > 0) {
      stats.failedFirstAttempt += evaln.failedCitations.length;
      const notes: string[] = [];
      if (evaln.missing.length > 0) {
        notes.push(
          jsonRetryNote(
            `Missing rubric scores for claim ids: ${evaln.missing.map((c) => c.id).join(", ")}. Every claim id must be scored.`,
          ),
        );
      }
      if (evaln.failedCitations.length > 0) {
        notes.push(citationRetryNote(evaln.failedCitations));
      }
      warn(
        `Judge: retrying pass (${evaln.missing.length} missing score(s), ${evaln.failedCitations.length} failed contradiction citation(s)).`,
      );
      const firstFailedCount = evaln.failedCitations.length;
      const retry = evaluate(
        await runValidatedPass(6, JudgeOutputSchema, judgePrompt(dossierJson) + notes.join("")),
      );
      stats.recoveredOnRetry += Math.max(0, firstFailedCount - retry.failedCitations.length);
      stats.droppedAfterRetry += retry.failedCitations.length;
      if (retry.failedCitations.length > 0) {
        warn(
          `Judge: dropping contradiction(s) with ${retry.failedCitations.length} citation(s) that failed verification twice.`,
        );
      }
      evaln = retry;
    }
    for (const m of evaln.missing) {
      warn(`Judge: dropping claim ${m.id} - no rubric scores after retry.`);
    }
    return { scoreById: evaln.scores, contradictions: evaln.kept };
  });

  // -------------------------------------------------------------------------
  // Deterministic assembly: statuses come from code, never from the model.
  // -------------------------------------------------------------------------
  const contradictedIds = new Set(contradictions.flatMap((c) => c.claim_ids));
  const contradictionByClaim = new Map<string, ContradictionDetail>();
  for (const con of contradictions) {
    for (const id of con.claim_ids) {
      if (!contradictionByClaim.has(id)) {
        contradictionByClaim.set(id, {
          passageA: con.passage_a,
          passageB: con.passage_b,
          explanation: con.explanation,
        });
      }
    }
  }

  const ledgerClaims: LedgerClaim[] = [];
  for (const c of scoredClaims) {
    const score = scoreById.get(c.id);
    if (!score) continue; // dropped by judge pass
    const supportPassages = supportByClaim.get(c.id) ?? [];
    const contradicted = contradictedIds.has(c.id);
    const { evidencePresent, status, absence } = resolveClaimStatus({
      claimType: typeById.get(c.id)!,
      contradicted,
      evidencePresent: score.evidence_present,
      supportDirectness: score.support_directness,
      quantified: score.quantified,
      verifiedPassageCount: supportPassages.length,
    });
    ledgerClaims.push({
      id: c.id,
      text: c.claim,
      type: typeById.get(c.id)!,
      status,
      sourceSentence: c.source_sentence,
      supportPassages: evidencePresent === "none" ? [] : supportPassages,
      absence,
      rubric: {
        evidencePresent,
        supportDirectness: score.support_directness,
        quantified: score.quantified,
        forecastDependent: score.forecast_dependent,
        assumptions: score.assumptions,
        contradicted,
        decisionImpact: score.decision_impact,
        decisionImpactReason: score.decision_impact_reason,
        justification: score.justification,
      },
      contradiction: contradictionByClaim.get(c.id),
    });
  }
  if (ledgerClaims.length === 0) {
    throw new PipelineError("No claims survived judging.", 6);
  }

  // -------------------------------------------------------------------------
  // Pass 7: Report - ranking, reviewer questions, fragility summary.
  // -------------------------------------------------------------------------
  const report = await progress(7, async () => {
    const ledgerJson = JSON.stringify(
      ledgerClaims.map((c) => ({
        id: c.id,
        claim: c.text,
        type: c.type,
        status: c.status,
        rubric: c.rubric,
      })),
      null,
      2,
    );
    const flagged = ledgerClaims.filter((c) => FLAGGED_STATUSES.includes(c.status));
    const run = () => runValidatedPass(7, ReportOutputSchema, reportPrompt(ledgerJson));
    let out = await run();
    let questionById = new Map(out.reviewer_questions.map((q) => [q.id, q.question]));
    if (flagged.some((c) => !questionById.has(c.id))) {
      const missing = flagged.filter((c) => !questionById.has(c.id)).map((c) => c.id);
      warn(`Report: missing reviewer question(s) for ${missing.join(", ")}; retrying pass.`);
      out = await runValidatedPass(
        7,
        ReportOutputSchema,
        reportPrompt(ledgerJson) +
          jsonRetryNote(
            `Missing reviewer questions for flagged claim ids: ${missing.join(", ")}. Every flagged claim needs exactly one question.`,
          ),
      );
      questionById = new Map(out.reviewer_questions.map((q) => [q.id, q.question]));
    }
    for (const c of flagged) {
      if (!questionById.has(c.id)) {
        // Code fallback so every flagged row still renders a question.
        warn(`Report: synthesizing fallback reviewer question for ${c.id}.`);
        questionById.set(
          c.id,
          `Can you walk us through the basis for this claim: "${c.text}"?`,
        );
      }
    }
    return { out, questionById };
  });

  for (const c of ledgerClaims) {
    if (FLAGGED_STATUSES.includes(c.status)) {
      c.reviewerQuestion = report.questionById.get(c.id);
    }
  }

  // Order by the report's ranking; anything the model omitted falls back to a
  // deterministic impact/severity sort appended at the end.
  const rankIndex = new Map(report.out.ranked_ids.map((id, i) => [id, i]));
  const ranked = [...ledgerClaims].sort((a, b) => {
    const ra = rankIndex.get(a.id);
    const rb = rankIndex.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return (
      IMPACT_ORDER[a.rubric.decisionImpact] - IMPACT_ORDER[b.rubric.decisionImpact] ||
      SEVERITY_ORDER[a.status] - SEVERITY_ORDER[b.status]
    );
  });

  const estimatedCostUsd =
    (usage.inputTokens * model.inputPricePerMtok +
      usage.cacheCreationTokens * model.inputPricePerMtok * CACHE_WRITE_MULTIPLIER +
      usage.cacheReadTokens * model.inputPricePerMtok * CACHE_READ_MULTIPLIER +
      usage.outputTokens * model.outputPricePerMtok) /
    1_000_000;
  const totalTokens =
    usage.inputTokens +
    usage.cacheCreationTokens +
    usage.cacheReadTokens +
    usage.outputTokens;

  // Server-side cost telemetry (never includes document content).
  console.log(
    `[evidence-ledger] usage caching=${cachingEnabled} total=${totalTokens} ` +
      `in=${usage.inputTokens} cacheWrite=${usage.cacheCreationTokens} ` +
      `cacheRead=${usage.cacheReadTokens} out=${usage.outputTokens} ` +
      `cost=$${estimatedCostUsd.toFixed(4)} perPass=${JSON.stringify(
        [...passUsage.entries()].map(([p, u]) => ({ pass: p, ...u })),
      )}`,
  );

  return {
    rubricVersion: RUBRIC_VERSION,
    fragilitySummary: report.out.fragility_summary,
    claims: ranked,
    verifierStats: stats,
    warnings,
    elapsedMs: Date.now() - started,
    usage: {
      inputTokens: usage.inputTokens,
      cacheCreationTokens: usage.cacheCreationTokens,
      cacheReadTokens: usage.cacheReadTokens,
      outputTokens: usage.outputTokens,
      totalTokens,
      estimatedCostUsd,
    },
  };
}
