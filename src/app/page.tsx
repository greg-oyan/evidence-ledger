"use client";

import { useMemo, useRef, useState } from "react";
import { MAX_DOCUMENT_CHARS } from "@/lib/config";
import { SAMPLE_DOCUMENT, SAMPLE_LABEL } from "@/lib/sample";
import {
  ABSENCE_STATEMENT,
  type AuditEvent,
  type DecisionImpact,
  type DerivedStatus,
  type LedgerClaim,
  type LedgerReport,
} from "@/lib/schemas";

const PASS_LABELS = [
  "Extract claims",
  "Classify claims",
  "Support search A (semantic)",
  "Support search B (adversarial)",
  "Support search C (section sweep)",
  "Judge and contradict",
  "Report",
];

type PassState = "pending" | "running" | "done";
type Phase = "idle" | "running" | "done" | "error";
type SortMode = "rank" | "impact-desc" | "impact-asc";

const IMPACT_ORDER: Record<DecisionImpact, number> = { high: 0, medium: 1, low: 2 };

const STATUS_STYLE: Record<DerivedStatus, string> = {
  Supported: "text-ok border-ok/40 bg-ok/10",
  "Weakly supported": "text-[#d8a030] border-[#d8a030]/40 bg-[#d8a030]/10",
  "No support found": "text-accent border-accent/40 bg-accent/10",
  Contradicted: "text-accent border-accent/60 bg-accent/15",
  "Opinion (not scoreable)": "text-muted border-border-subtle bg-surface-raised",
};

export default function Home() {
  const [document, setDocument] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [passStates, setPassStates] = useState<PassState[]>(Array(7).fill("pending"));
  const [report, setReport] = useState<LedgerReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>("rank");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [rubricOpen, setRubricOpen] = useState(false);
  const [sampleLoaded, setSampleLoaded] = useState(false);
  const runningRef = useRef(false);

  const overLimit = document.length > MAX_DOCUMENT_CHARS;
  const canAudit = document.trim().length > 0 && !overLimit && phase !== "running";

  function loadSample() {
    setDocument(SAMPLE_DOCUMENT);
    setSampleLoaded(true);
  }

  async function runAudit() {
    if (!canAudit || runningRef.current) return;
    runningRef.current = true;
    setPhase("running");
    setReport(null);
    setError(null);
    setExpanded(new Set());
    setSortMode("rank");
    setPassStates(Array(7).fill("pending"));
    try {
      const response = await fetch("/api/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document }),
      });
      if (!response.body) throw new Error("No response stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sawTerminal = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as AuditEvent;
          if (event.type === "pass") {
            setPassStates((prev) => {
              const next = [...prev];
              next[event.pass - 1] = event.state === "start" ? "running" : "done";
              return next;
            });
          } else if (event.type === "result") {
            setReport(event.report);
            setPhase("done");
            sawTerminal = true;
          } else if (event.type === "error") {
            setError(event.message);
            setPhase("error");
            sawTerminal = true;
          }
        }
      }
      if (!sawTerminal) {
        setError("The audit stream ended without a result.");
        setPhase("error");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("error");
    } finally {
      runningRef.current = false;
    }
  }

  const sortedClaims = useMemo(() => {
    if (!report) return [];
    if (sortMode === "rank") return report.claims;
    const dir = sortMode === "impact-desc" ? 1 : -1;
    return [...report.claims].sort(
      (a, b) =>
        dir * (IMPACT_ORDER[a.rubric.decisionImpact] - IMPACT_ORDER[b.rubric.decisionImpact]),
    );
  }, [report, sortMode]);

  function cycleSort() {
    setSortMode((m) => (m === "rank" ? "impact-desc" : m === "impact-desc" ? "impact-asc" : "rank"));
  }

  function toggleRow(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-10">
      <header className="mb-8 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Evidence Ledger</h1>
          <p className="mt-1 text-sm text-muted">
            Paste a document. Every major claim is extracted, classified, scored against a
            fixed rubric, and matched to verbatim supporting passages — or flagged with a
            documented absence.
          </p>
        </div>
        <button
          onClick={() => setRubricOpen(true)}
          className="shrink-0 rounded border border-primary/50 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/10"
        >
          Rubric v1.0
        </button>
      </header>

      <section className="rounded-lg border border-border-subtle bg-surface p-4">
        <textarea
          value={document}
          onChange={(e) => {
            setDocument(e.target.value);
            setSampleLoaded(e.target.value === SAMPLE_DOCUMENT);
          }}
          placeholder="Paste the document to audit…"
          spellCheck={false}
          className="h-64 w-full resize-y rounded border border-border-subtle bg-background p-3 text-sm leading-relaxed outline-none placeholder:text-muted focus:border-primary"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            onClick={runAudit}
            disabled={!canAudit}
            className="rounded bg-primary px-5 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {phase === "running" ? "Auditing…" : "Audit"}
          </button>
          <button
            onClick={loadSample}
            disabled={phase === "running"}
            className="rounded border border-border-subtle px-4 py-2 text-sm text-foreground hover:border-primary hover:text-primary disabled:opacity-40"
          >
            Load Sample Document
          </button>
          {sampleLoaded && (
            <span className="rounded-full border border-accent/50 px-2.5 py-0.5 text-xs text-accent">
              {SAMPLE_LABEL}
            </span>
          )}
          <span
            className={`ml-auto text-xs tabular-nums ${overLimit ? "font-semibold text-accent" : "text-muted"}`}
          >
            {document.length.toLocaleString()} / {MAX_DOCUMENT_CHARS.toLocaleString()} characters
          </span>
        </div>
      </section>

      {phase === "running" && (
        <section className="mt-6 rounded-lg border border-border-subtle bg-surface p-4">
          <h2 className="text-sm font-semibold">Running audit</h2>
          <ol className="mt-3 space-y-1.5">
            {PASS_LABELS.map((label, i) => (
              <li key={label} className="flex items-center gap-2 text-sm">
                <span
                  className={
                    passStates[i] === "done"
                      ? "text-ok"
                      : passStates[i] === "running"
                        ? "text-primary"
                        : "text-muted"
                  }
                >
                  {passStates[i] === "done" ? "✓" : passStates[i] === "running" ? "●" : "○"}
                </span>
                <span className={passStates[i] === "pending" ? "text-muted" : ""}>
                  Pass {i + 1}: {label}
                  {passStates[i] === "running" && <span className="animate-pulse"> …</span>}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {phase === "error" && error && (
        <section className="mt-6 rounded-lg border border-accent/50 bg-accent/10 p-4 text-sm">
          <h2 className="font-semibold text-accent">Audit failed</h2>
          <p className="mt-1">{error}</p>
        </section>
      )}

      {phase === "done" && report && (
        <>
          <section className="mt-6 rounded-lg border border-primary/40 bg-surface p-4">
            <h2 className="text-sm font-semibold text-primary">Decision risk summary</h2>
            <p className="mt-2 text-sm leading-relaxed">{report.fragilitySummary}</p>
            <p className="mt-3 text-xs text-muted">
              {report.claims.length} claims · audit completed in{" "}
              {(report.elapsedMs / 1000).toFixed(1)}s · citations verified{" "}
              {report.verifierStats.passed}/{report.verifierStats.checked} · Rubric v
              {report.rubricVersion}
            </p>
          </section>

          <section className="mt-6 overflow-x-auto rounded-lg border border-border-subtle bg-surface">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3 font-medium">Claim</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">
                    <button onClick={cycleSort} className="uppercase tracking-wide hover:text-primary">
                      Impact{" "}
                      {sortMode === "rank" ? "⇅" : sortMode === "impact-desc" ? "↓" : "↑"}
                    </button>
                  </th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {sortedClaims.map((claim) => (
                  <ClaimRow
                    key={claim.id}
                    claim={claim}
                    expanded={expanded.has(claim.id)}
                    onToggle={() => toggleRow(claim.id)}
                  />
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      {rubricOpen && <RubricModal onClose={() => setRubricOpen(false)} />}

      <footer className="mt-10 text-center text-xs text-muted">
        Stateless: documents and results are never stored. Every quoted passage passed a
        deterministic exact-match check against your document.
      </footer>
    </main>
  );
}

function ClaimRow({
  claim,
  expanded,
  onToggle,
}: {
  claim: LedgerClaim;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr
        onClick={onToggle}
        className="cursor-pointer border-b border-border-subtle last:border-b-0 hover:bg-surface-raised"
      >
        <td className="px-4 py-3">
          <span className="mr-2 text-xs text-muted">{expanded ? "▾" : "▸"}</span>
          {claim.text}
        </td>
        <td className="whitespace-nowrap px-4 py-3 text-muted">{claim.type}</td>
        <td className="px-4 py-3 capitalize">{claim.rubric.decisionImpact}</td>
        <td className="px-4 py-3">
          <span
            className={`inline-block whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs ${STATUS_STYLE[claim.status]}`}
          >
            {claim.status}
          </span>
        </td>
      </tr>
      {expanded && (
        <tr className="border-b border-border-subtle bg-background/60 last:border-b-0">
          <td colSpan={4} className="px-6 py-4">
            <div className="grid gap-4 text-sm md:grid-cols-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Rubric scores
                </h3>
                <dl className="mt-2 space-y-1">
                  <RubricField
                    label="Evidence present"
                    value={
                      claim.rubric.evidencePresent === "none"
                        ? "none found in 3 passes"
                        : claim.rubric.evidencePresent
                    }
                  />
                  <RubricField label="Support directness" value={claim.rubric.supportDirectness} />
                  <RubricField label="Quantified" value={claim.rubric.quantified ? "yes" : "no"} />
                  <RubricField
                    label="Forecast-dependent"
                    value={claim.rubric.forecastDependent ? "yes" : "no"}
                  />
                  <RubricField label="Assumptions" value={claim.rubric.assumptions} />
                  <RubricField
                    label="Contradicted"
                    value={claim.rubric.contradicted ? "yes" : "no"}
                  />
                  <RubricField
                    label="Decision impact"
                    value={`${claim.rubric.decisionImpact} — ${claim.rubric.decisionImpactReason}`}
                  />
                </dl>
                <p className="mt-2 text-xs text-muted">{claim.rubric.justification}</p>
              </div>
              <div className="space-y-4">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Source sentence
                  </h3>
                  <blockquote className="mt-2 border-l-2 border-primary/60 pl-3 text-sm italic text-foreground/90">
                    “{claim.sourceSentence}”
                  </blockquote>
                </div>
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Supporting passages
                  </h3>
                  {claim.absence ? (
                    <p className="mt-2 text-sm text-accent">{ABSENCE_STATEMENT}</p>
                  ) : claim.supportPassages.length > 0 ? (
                    <ul className="mt-2 space-y-2">
                      {claim.supportPassages.map((p, i) => (
                        <li key={i}>
                          <blockquote className="border-l-2 border-ok/60 pl-3 text-sm italic text-foreground/90">
                            “{p}”
                          </blockquote>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-sm text-muted">
                      {claim.status === "Opinion (not scoreable)"
                        ? "Opinions are not scored for support."
                        : ABSENCE_STATEMENT}
                    </p>
                  )}
                </div>
                {claim.contradiction && (
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-accent">
                      Contradiction
                    </h3>
                    <blockquote className="mt-2 border-l-2 border-accent/70 pl-3 text-sm italic">
                      “{claim.contradiction.passageA}”
                    </blockquote>
                    <blockquote className="mt-2 border-l-2 border-accent/70 pl-3 text-sm italic">
                      “{claim.contradiction.passageB}”
                    </blockquote>
                    <p className="mt-2 text-xs text-muted">{claim.contradiction.explanation}</p>
                  </div>
                )}
                {claim.reviewerQuestion && (
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-primary">
                      Ask the author
                    </h3>
                    <p className="mt-2 text-sm">{claim.reviewerQuestion}</p>
                  </div>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function RubricField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-40 shrink-0 text-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function RubricModal({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-border-subtle bg-surface p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <h2 className="text-lg font-semibold">Rubric v1.0</h2>
          <button onClick={onClose} className="text-muted hover:text-foreground" aria-label="Close">
            ✕
          </button>
        </div>
        <p className="mt-2 text-sm text-muted">
          Every extracted claim is scored on these fields. The derived status is computed by a
          deterministic function in code — the model never picks the status.
        </p>
        <div className="mt-4 space-y-3 text-sm">
          <RubricDef
            name="Evidence present"
            values="yes / partial / none found in 3 passes"
            detail="Whether verified passages elsewhere in the document establish the claim. A claim only earns the absence label after three independent search passes (semantic, adversarial, section sweep) find no verifiable passage."
          />
          <RubricDef
            name="Support directness"
            values="direct / adjacent / no"
            detail="Whether the supporting passages state or demonstrate the claim itself, or merely relate to it."
          />
          <RubricDef
            name="Quantified"
            values="yes / no"
            detail="The claim asserts a specific number or measurable magnitude."
          />
          <RubricDef
            name="Forecast-dependent"
            values="yes / no"
            detail="The claim's truth depends on a future outcome."
          />
          <RubricDef
            name="Assumptions"
            values="stated / implied / absent"
            detail="Whether the assumptions behind the claim are stated in the document, recoverable but unstated, or never surfaced."
          />
          <RubricDef
            name="Contradicted"
            values="yes / no"
            detail="The document disagrees with itself on this claim. Always shown with both conflicting passages, quoted verbatim and machine-verified."
          />
          <RubricDef
            name="Decision impact"
            values="high / medium / low"
            detail="How much this claim being wrong would change a reviewer's decision, with a one-line reason."
          />
        </div>
        <h3 className="mt-5 text-sm font-semibold">Derived status</h3>
        <ul className="mt-2 space-y-1 text-sm text-muted">
          <li>
            <span className="text-foreground">Opinion (not scoreable)</span> — the claim is an
            opinion; support is not scored.
          </li>
          <li>
            <span className="text-foreground">Contradicted</span> — a verified contradiction
            involves this claim.
          </li>
          <li>
            <span className="text-foreground">No support found</span> — no verified passage
            across all three search passes.
          </li>
          <li>
            <span className="text-foreground">Supported</span> — evidence present is
            &ldquo;yes&rdquo; with direct support.
          </li>
          <li>
            <span className="text-foreground">Weakly supported</span> — everything else
            (partial evidence, or adjacent/no directness).
          </li>
        </ul>
        <p className="mt-4 text-xs text-muted">
          Every quoted passage shown in the ledger passed a deterministic exact-string match
          against the pasted document (whitespace collapsed; common Unicode punctuation variants
          folded to ASCII). A citation that fails this check is never rendered.
        </p>
      </div>
    </div>
  );
}

function RubricDef({ name, values, detail }: { name: string; values: string; detail: string }) {
  return (
    <div className="rounded border border-border-subtle bg-background/50 p-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{name}</span>
        <span className="text-xs text-primary">{values}</span>
      </div>
      <p className="mt-1 text-xs text-muted">{detail}</p>
    </div>
  );
}
