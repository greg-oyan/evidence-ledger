"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_DOCUMENT_CHARS, PRICE_DISPLAY } from "@/lib/config";
import SourcePackWorkflow from "./SourcePackWorkflow";
import sampleAuditFixture from "@/lib/fixtures/sample-audit.json";
import { SAMPLE_DOCUMENT, SAMPLE_LABEL } from "@/lib/sample";
import {
  ABSENCE_STATEMENT,
  type AuditEvent,
  type DecisionImpact,
  type DerivedStatus,
  type LedgerClaim,
  type LedgerReport,
} from "@/lib/schemas";

const DEMO_REPORT = sampleAuditFixture as unknown as LedgerReport;

const PASS_LABELS = [
  "Extract claims",
  "Classify claims",
  "Support search A (semantic)",
  "Support search B (adversarial)",
  "Support search C (section sweep)",
  "Judge and contradict",
  "Report",
];

// Replay pacing for the precomputed demo (ms per pass; ~7s total).
const DEMO_PASS_DURATIONS_MS = [1100, 700, 1100, 1100, 500, 1500, 900];

const PENDING_DOC_KEY = "el-pending-document";
const PENDING_SESSION_KEY = "el-pending-session";

type PassState = "pending" | "running" | "done";
type Phase = "idle" | "paying" | "running" | "done" | "error";
type SortMode = "rank" | "impact-desc" | "impact-asc";

const IMPACT_ORDER: Record<DecisionImpact, number> = { high: 0, medium: 1, low: 2 };

const STATUS_STYLE: Record<DerivedStatus, string> = {
  Supported: "text-ok border-ok/40 bg-ok/10",
  "Weakly supported": "text-[#d8a030] border-[#d8a030]/40 bg-[#d8a030]/10",
  "No support found": "text-accent border-accent/40 bg-accent/10",
  Contradicted: "text-accent border-accent/60 bg-accent/15",
  "Opinion (not scoreable)": "text-muted border-border-subtle bg-surface-raised",
};

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function readSessionValue(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeSessionValue(key: string, value: string): boolean {
  try {
    sessionStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeSessionValue(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Storage can be blocked by browser policy. React state still recovers the
    // current tab, and no server-side document storage is introduced.
  }
}

export default function Home() {
  const [document, setDocument] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [passStates, setPassStates] = useState<PassState[]>(Array(7).fill("pending"));
  const [report, setReport] = useState<LedgerReport | null>(null);
  const [isDemoResult, setIsDemoResult] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>("rank");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [rubricOpen, setRubricOpen] = useState(false);
  const runningRef = useRef(false);
  const demoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const auditSectionRef = useRef<HTMLDivElement>(null);

  const overLimit = document.length > MAX_DOCUMENT_CHARS;
  const isSample = document === SAMPLE_DOCUMENT;
  const canAct = document.trim().length > 0 && !overLimit && phase !== "running" && phase !== "paying";

  // Handle returning from Stripe Checkout (?cs=...) or a canceled payment.
  // One-time hydration from the URL and sessionStorage (external systems);
  // the synchronous setState here is the intended way to restore that state.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const restorePendingState = () => {
      const storedDocument = readSessionValue(PENDING_DOC_KEY);
      const storedSession = readSessionValue(PENDING_SESSION_KEY);
      if (storedDocument) setDocument(storedDocument);
      setPendingSessionId(storedSession);
      setPhase((current) => (current === "paying" ? "idle" : current));
    };

    // Browser Back from Stripe can restore the page from BFCache with the
    // pre-redirect "paying" state. Rehydrate storage and re-enable actions.
    window.addEventListener("pageshow", restorePendingState);

    const params = new URLSearchParams(window.location.search);
    const checkoutWorkflow = params.get("workflow");
    const cs = params.get("cs");
    const canceled = params.get("canceled");
    // The source-pack component owns its Stripe return state and must retain
    // the query string until it has captured the session id.
    if (checkoutWorkflow === "source-pack") {
      return () => window.removeEventListener("pageshow", restorePendingState);
    }
    if (!cs && !canceled) {
      restorePendingState();
      return () => window.removeEventListener("pageshow", restorePendingState);
    }
    window.history.replaceState(null, "", window.location.pathname);
    const stored = readSessionValue(PENDING_DOC_KEY);
    if (canceled) {
      if (stored) setDocument(stored);
      setPhase("idle");
      setNotice("Payment canceled. Your document is still in the editor - nothing was charged beyond what Stripe shows.");
      return () => window.removeEventListener("pageshow", restorePendingState);
    }
    if (cs) {
      setPendingSessionId(cs);
      storeSessionValue(PENDING_SESSION_KEY, cs);
      if (!stored) {
        setError(
          "We couldn't find your document in this browser tab (it is kept only in this tab and never stored on our servers). Paste exactly the document you paid for and click the audit button - your payment will still be honored if it matches.",
        );
        setPhase("error");
        return () => window.removeEventListener("pageshow", restorePendingState);
      }
      setDocument(stored);
      void runPaidAudit(stored, cs);
    }
    return () => window.removeEventListener("pageshow", restorePendingState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  function resetRun() {
    setReport(null);
    setError(null);
    setNotice(null);
    setExpanded(new Set());
    setSortMode("rank");
    setPassStates(Array(7).fill("pending"));
    if (demoTimerRef.current) clearTimeout(demoTimerRef.current);
  }

  // Free demo: replays the bundled precomputed audit result through the
  // normal UI. No network calls - the fixture ships with the page.
  function runDemo() {
    if (runningRef.current) return;
    resetRun();
    setDocument(SAMPLE_DOCUMENT);
    setIsDemoResult(true);
    setPhase("running");
    auditSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    let pass = 0;
    const advance = () => {
      setPassStates((prev) => {
        const next = [...prev];
        if (pass > 0) next[pass - 1] = "done";
        if (pass < 7) next[pass] = "running";
        return next;
      });
      if (pass < 7) {
        demoTimerRef.current = setTimeout(advance, DEMO_PASS_DURATIONS_MS[pass]);
        pass += 1;
      } else {
        setReport(DEMO_REPORT);
        setPhase("done");
      }
    };
    advance();
  }

  // Paid flow step 1: stash the document in this tab, send only its hash to
  // the server, and hand off to Stripe's hosted checkout page.
  async function startCheckout() {
    if (!canAct) return;
    resetRun();
    setPhase("paying");
    try {
      if (!storeSessionValue(PENDING_DOC_KEY, document)) {
        throw new Error(
          "This browser blocked checkout recovery storage. Enable session storage and try again so your document can survive the Stripe redirect.",
        );
      }
      const docHash = await sha256Hex(document);
      const response = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ docHash, docChars: document.length }),
      });
      const body = (await response.json()) as { url?: string; message?: string };
      if (!response.ok || !body.url) {
        throw new Error(body.message ?? "We couldn't start checkout. Please try again.");
      }
      window.location.assign(body.url);
    } catch (err) {
      setPhase("error");
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Retry path for a paid session when the document had to be re-pasted.
  async function retryPaidAudit() {
    if (!pendingSessionId || !canAct) return;
    await runPaidAudit(document, pendingSessionId);
  }

  // Paid flow step 2 (after returning from Stripe): stream the audit.
  async function runPaidAudit(doc: string, checkoutSessionId: string) {
    if (runningRef.current) return;
    runningRef.current = true;
    resetRun();
    setIsDemoResult(false);
    setPhase("running");
    setPendingSessionId(checkoutSessionId);
    storeSessionValue(PENDING_SESSION_KEY, checkoutSessionId);
    auditSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const response = await fetch("/api/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document: doc, checkoutSessionId }),
      });
      if (!response.body) throw new Error("No response stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sawTerminal = false;

      const handleEvent = (event: AuditEvent) => {
        if (event.type === "pass") {
          setPassStates((prev) => {
            const next = [...prev];
            next[event.pass - 1] = event.state === "start" ? "running" : "done";
            return next;
          });
          return;
        }
        if (event.type === "result") {
          setReport(event.report);
          setPhase("done");
          sawTerminal = true;
          setPendingSessionId(null);
          removeSessionValue(PENDING_DOC_KEY);
          removeSessionValue(PENDING_SESSION_KEY);
          return;
        }

        setError(event.message);
        setPhase("error");
        sawTerminal = true;
        if (event.canRetryPayment === false) {
          setPendingSessionId(null);
          removeSessionValue(PENDING_SESSION_KEY);
        } else {
          setPendingSessionId(checkoutSessionId);
          storeSessionValue(PENDING_SESSION_KEY, checkoutSessionId);
        }
      };

      const parseEvent = (line: string): AuditEvent => {
        try {
          return JSON.parse(line) as AuditEvent;
        } catch {
          throw new Error("The audit service returned an unreadable response.");
        }
      };

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          handleEvent(parseEvent(line));
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleEvent(parseEvent(buffer));
      if (!sawTerminal) {
        setError(
          response.ok
            ? "The audit stream ended unexpectedly, so the payment state is uncertain. Retry with the existing payment; do not pay again. If it was already claimed, keep your receipt and contact the site operator."
            : "The audit service could not verify this request, so the payment state is uncertain. Retry with the existing payment; do not pay again. If it was already claimed, keep your receipt and contact the site operator.",
        );
        setPhase("error");
      }
    } catch {
      setError(
        "We couldn't reach the audit service, so the payment state is uncertain. Your document remains in this tab. Retry with the existing payment, do not pay again, and contact the site operator with your receipt if Stripe says it was already claimed.",
      );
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

  const hasRetrySession = !!pendingSessionId;

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-5 py-8 sm:px-6 sm:py-10 xl:max-w-6xl">
      {/* ---------- Header ---------- */}
      <header className="mb-10 flex items-start justify-between gap-4">
        <span className="text-sm font-semibold tracking-tight text-foreground">
          Evidence Ledger
        </span>
        <button
          onClick={() => setRubricOpen(true)}
          className="shrink-0 rounded border border-primary/50 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/10"
        >
          Rubric v1.0
        </button>
      </header>

      {/* ---------- Hero ---------- */}
      <section className="mb-12">
        <h1 className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
          Before you approve it, <span className="text-primary">verify it</span>.
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-relaxed text-foreground/90">
          Evidence Ledger is for the person who has to sign off on a document they didn&rsquo;t
          write. Add the primary memo and the exhibits that are supposed to support it. Evidence
          Ledger extracts the memo&rsquo;s claims, retrieves bounded candidate evidence from the
          source pack, and returns a claim-by-claim verification ledger with every quote checked
          against the parsed source by deterministic code.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            onClick={() =>
              window.document
                .getElementById("source-pack")
                ?.scrollIntoView({ behavior: "smooth" })
            }
            disabled={phase === "running" || phase === "paying"}
            className="rounded bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-40"
          >
            Verify a source pack — {PRICE_DISPLAY}
          </button>
          <button
            onClick={runDemo}
            disabled={phase === "running" || phase === "paying"}
            className="rounded border border-accent/60 px-5 py-2.5 text-sm font-semibold text-accent hover:bg-accent/10"
          >
            Watch the free internal-audit demo
          </button>
        </div>
        <p className="mt-3 max-w-3xl text-xs text-muted">
          The bundled demos replay synthetic, precomputed results — free, no signup, and no paid
          API calls. Paid verification runs live on your memo and source pack.
        </p>
      </section>

      {/* ---------- How it works ---------- */}
      <section className="mb-12 grid gap-4 sm:grid-cols-3">
        <StepCard
          n="1"
          title="Memo plus exhibits"
          body="Paste one primary memo and attach the PDF, DOCX, TXT, or CSV files that are supposed to substantiate it."
        />
        <StepCard
          n="2"
          title="Bounded retrieval"
          body="Claims come only from the memo. Embeddings retrieve candidate chunks; bounded retries expand terms and route to likely sources when evidence is thin."
        />
        <StepCard
          n="3"
          title="Source verification ledger"
          body="Anthropic judges entailment, scope, and conflict. Deterministic code owns the final status and blocks every quote that does not exist in its parsed source."
        />
      </section>

      <SourcePackWorkflow />

      {/* ---------- Differentiator ---------- */}
      <section className="my-12 rounded-lg border border-primary/30 bg-surface p-5">
        <h2 className="text-base font-semibold">What generic AI review cannot promise</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-foreground/90">
          A chatbot can cite a filename or quote that was never in the packet. Here, the model can
          propose only a chunk id and exact quote. Code then looks up the trusted parser metadata
          and verifies the quote character for character; anything it cannot confirm is dropped
          before the reviewer sees it.
        </p>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">
          Embeddings rank candidates but never decide the outcome. Source-pack statuses are
          assigned by a tested deterministic function:{" "}
          <span className="text-foreground/90">
            Verified by source · Partially verified · Source conflicts with claim · Evidence not
            provided · Not independently verifiable
          </span>
          .
        </p>
      </section>

      {/* ---------- Tool ---------- */}
      <section
        ref={auditSectionRef}
        className="scroll-mt-6 rounded-lg border border-border-subtle bg-surface p-4"
      >
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold">Internal consistency audit</h2>
          <span className="text-xs text-muted">
            One-time {PRICE_DISPLAY} per audit · no account · never stored on our servers
          </span>
        </div>
        <p className="mb-3 max-w-3xl text-xs leading-relaxed text-muted">
          Secondary workflow: checks a document against itself for internal support and
          contradiction. It does not verify claims against external sources. The original
          seven-pass M2 audit, free demo, rubric, payment gate, and recovery behavior remain
          available here.
        </p>
        <textarea
          value={document}
          onChange={(e) => setDocument(e.target.value)}
          placeholder="Paste the document to audit…"
          spellCheck={false}
          className="h-56 w-full resize-y rounded border border-border-subtle bg-background p-3 text-sm leading-relaxed outline-none placeholder:text-muted focus:border-primary"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {isSample ? (
            <button
              onClick={runDemo}
              disabled={phase === "running" || phase === "paying"}
              className="rounded bg-primary px-5 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-40"
            >
              Run free demo replay
            </button>
          ) : (
            <button
              onClick={startCheckout}
              disabled={!canAct}
              className="rounded bg-accent px-5 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {phase === "paying" ? "Opening checkout…" : `Audit — ${PRICE_DISPLAY}`}
            </button>
          )}
          {hasRetrySession && !isSample && (
            <button
              onClick={retryPaidAudit}
              disabled={!canAct}
              className="rounded border border-primary/60 px-4 py-2 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-40"
            >
              Run audit with my existing payment
            </button>
          )}
          <button
            onClick={() => {
              setDocument(SAMPLE_DOCUMENT);
              setNotice(null);
            }}
            disabled={phase === "running" || phase === "paying"}
            className="rounded border border-border-subtle px-4 py-2 text-sm text-foreground hover:border-primary hover:text-primary disabled:opacity-40"
          >
            Load Sample Document
          </button>
          {isSample && (
            <span className="rounded-full border border-accent/50 px-2.5 py-0.5 text-xs text-accent">
              {SAMPLE_LABEL}
            </span>
          )}
          <span
            className={`ml-auto text-xs tabular-nums ${overLimit ? "font-semibold text-accent" : "text-muted"}`}
          >
            {document.length.toLocaleString()} / {MAX_DOCUMENT_CHARS.toLocaleString()}
          </span>
        </div>
        {isSample && (
          <p className="mt-2 text-xs text-muted">
            This is the bundled synthetic sample. Its audit is precomputed and replays for free
            — payment is only for your own documents.
          </p>
        )}
        {overLimit && (
          <p className="mt-2 text-sm text-accent">
            This document is over the {MAX_DOCUMENT_CHARS.toLocaleString()}-character limit.
            Trim it down and the audit button will re-enable.
          </p>
        )}
        {notice && <p className="mt-2 text-sm text-primary">{notice}</p>}
      </section>

      {/* ---------- Progress ---------- */}
      {phase === "running" && (
        <section className="mt-6 rounded-lg border border-border-subtle bg-surface p-4">
          <h2 className="text-sm font-semibold">
            {isDemoResult ? "Replaying precomputed audit" : "Running audit"}
          </h2>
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

      {/* ---------- Error ---------- */}
      {phase === "error" && error && (
        <section className="mt-6 rounded-lg border border-accent/50 bg-accent/10 p-4 text-sm">
          <h2 className="font-semibold text-accent">Something needs your attention</h2>
          <p className="mt-1 leading-relaxed">{error}</p>
        </section>
      )}

      {/* ---------- Results ---------- */}
      {phase === "done" && report && (
        <>
          {isDemoResult && (
            <section className="mt-6 rounded-lg border border-accent/50 bg-accent/10 p-4 text-sm">
              <span className="font-semibold text-accent">Precomputed demonstration.</span>{" "}
              This is the stored result of a real audit of the synthetic sample memo, replayed
              without calling the model. A paid audit runs the full pipeline live on your
              document.
            </section>
          )}
          <section className="mt-6 rounded-lg border border-primary/40 bg-surface p-4">
            <h2 className="text-sm font-semibold text-primary">Decision risk summary</h2>
            <p className="mt-2 text-sm leading-relaxed">{report.fragilitySummary}</p>
            <p className="mt-3 text-xs text-muted">
              {report.claims.length} claims · audit ran in {(report.elapsedMs / 1000).toFixed(1)}s
              {isDemoResult ? " (original run)" : ""} · citations verified{" "}
              {report.verifierStats.passed}/{report.verifierStats.checked} · Rubric v
              {report.rubricVersion}
            </p>
          </section>

          <section className="mt-6 overflow-x-auto rounded-lg border border-border-subtle bg-surface">
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3 font-medium">Claim</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">
                    <button onClick={cycleSort} className="uppercase tracking-wide hover:text-primary">
                      Impact {sortMode === "rank" ? "⇅" : sortMode === "impact-desc" ? "↓" : "↑"}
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

      {/* ---------- Footer ---------- */}
      <footer className="mt-12 space-y-1 border-t border-border-subtle pt-6 text-center text-xs text-muted">
        <p>
          Documents are processed in memory and never stored on our servers. Checkout recovery
          uses this browser tab&apos;s session storage.
        </p>
        <p>
          Contact:{" "}
          <a href="mailto:Gregory.Oyan@gmail.com" className="text-primary hover:underline">
            Gregory.Oyan@gmail.com
          </a>
        </p>
      </footer>
    </main>
  );
}

function StepCard({ n, title, body }: { n: string; title: string; body: string }) {
  return (
    <div className="rounded-lg border border-border-subtle bg-surface p-4">
      <div className="flex items-baseline gap-2">
        <span className="text-lg font-semibold text-primary">{n}</span>
        <h3 className="text-sm font-semibold">{title}</h3>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
    </div>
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
          <td colSpan={4} className="px-4 py-4 sm:px-6">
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
