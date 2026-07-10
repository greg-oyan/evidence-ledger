"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PRICE_DISPLAY } from "@/lib/config";
import { SOURCE_PACK_LIMITS, SUPPORTED_SOURCE_TYPES } from "@/lib/sourcePack/limits";
import {
  SAMPLE_PRIMARY_MEMO,
  SAMPLE_SOURCE_FILES,
  SAMPLE_SOURCE_PACK_LABEL,
  SAMPLE_SOURCE_PACK_REPORT,
} from "@/lib/sourcePack/sample";
import type {
  SourcePackEvent,
  SourcePackReport,
  SourcePackStage,
  SourcePackStatus,
} from "@/lib/sourcePack/types";

const PENDING_MEMO_KEY = "el-source-pack-primary-memo";
const PENDING_SESSION_KEY = "el-source-pack-session";
const PENDING_HASH_KEY = "el-source-pack-hash";
const PENDING_MANIFEST_KEY = "el-source-pack-manifest";

type Phase = "idle" | "paying" | "running" | "done" | "error";

const STAGE_LABELS: ReadonlyArray<{ stage: SourcePackStage; label: string }> = [
  { stage: "validating", label: "Validate limits" },
  { stage: "parsing", label: "Parse source files" },
  { stage: "extracting_claims", label: "Extract memo claims" },
  { stage: "retrieving", label: "Retrieve candidate evidence" },
  { stage: "judging", label: "Judge entailment and conflict" },
  { stage: "verifying_quotes", label: "Verify every quoted source" },
  { stage: "complete", label: "Build verification ledger" },
];

const STATUS_STYLE: Record<SourcePackStatus, string> = {
  "Verified by source": "border-ok/40 bg-ok/10 text-ok",
  "Partially verified": "border-[#d8a030]/40 bg-[#d8a030]/10 text-[#d8a030]",
  "Source conflicts with claim": "border-accent/60 bg-accent/15 text-accent",
  "Evidence not provided": "border-accent/40 bg-accent/10 text-accent",
  "Not independently verifiable": "border-border-subtle bg-surface-raised text-muted",
};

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
    // Storage can be blocked; React state still works for the current page.
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function manifestFor(files: readonly File[]): string {
  return JSON.stringify(
    files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
  );
}

function validateClientLimits(primaryMemo: string, files: readonly File[]): string | null {
  if (!primaryMemo.trim()) return "Paste the primary memo before adding its source pack.";
  if (primaryMemo.length > SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters) {
    return `The primary memo exceeds ${SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters.toLocaleString()} characters.`;
  }
  if (files.length < 1) return "Add at least one supporting source file.";
  if (files.length > SOURCE_PACK_LIMITS.maxSourceFiles) {
    return `A source pack may contain at most ${SOURCE_PACK_LIMITS.maxSourceFiles} files.`;
  }
  const allowedExtensions: ReadonlySet<string> = new Set(
    Object.values(SUPPORTED_SOURCE_TYPES).map(({ extension }) => extension),
  );
  let total = 0;
  for (const file of files) {
    const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!allowedExtensions.has(extension)) {
      return `${file.name} is not a supported PDF, DOCX, TXT, or CSV file.`;
    }
    if (file.size > SOURCE_PACK_LIMITS.maxFileBytes) {
      return `${file.name} exceeds the ${formatBytes(SOURCE_PACK_LIMITS.maxFileBytes)} per-file limit.`;
    }
    total += file.size;
  }
  if (total > SOURCE_PACK_LIMITS.maxTotalSourceBytes) {
    return `The source pack exceeds the ${formatBytes(SOURCE_PACK_LIMITS.maxTotalSourceBytes)} total limit.`;
  }
  return null;
}

function buildFormData(
  primaryMemo: string,
  files: readonly File[],
  checkoutSessionId?: string,
): FormData {
  const form = new FormData();
  form.set("primaryMemo", primaryMemo);
  form.set("primaryMemoFilename", "Primary-Memo.txt");
  if (checkoutSessionId) form.set("checkoutSessionId", checkoutSessionId);
  for (const file of files) form.append("sources", file, file.name);
  return form;
}

export default function SourcePackWorkflow() {
  const [primaryMemo, setPrimaryMemo] = useState("");
  const [sourceFiles, setSourceFiles] = useState<File[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [report, setReport] = useState<SourcePackReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [expectedManifest, setExpectedManifest] = useState<string | null>(null);
  const [currentStage, setCurrentStage] = useState<SourcePackStage | null>(null);
  const [progressMessage, setProgressMessage] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const runningRef = useRef(false);
  const demoTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const totalBytes = useMemo(
    () => sourceFiles.reduce((sum, file) => sum + file.size, 0),
    [sourceFiles],
  );
  const isSample =
    primaryMemo === SAMPLE_PRIMARY_MEMO &&
    sourceFiles.length === SAMPLE_SOURCE_FILES.length &&
    sourceFiles.every((file, index) => file.name === SAMPLE_SOURCE_FILES[index].name);
  const limitError = validateClientLimits(primaryMemo, sourceFiles);
  const isBusy = phase === "paying" || phase === "running";

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const restore = () => {
      const storedMemo = readSessionValue(PENDING_MEMO_KEY);
      const storedSession = readSessionValue(PENDING_SESSION_KEY);
      const storedManifest = readSessionValue(PENDING_MANIFEST_KEY);
      if (storedMemo) setPrimaryMemo(storedMemo);
      setPendingSessionId(storedSession);
      setExpectedManifest(storedManifest);
      setPhase((current) => (current === "paying" ? "idle" : current));
    };
    window.addEventListener("pageshow", restore);

    const params = new URLSearchParams(window.location.search);
    if (params.get("workflow") !== "source-pack") {
      restore();
      return () => window.removeEventListener("pageshow", restore);
    }

    const cs = params.get("cs");
    const canceled = params.get("canceled");
    window.history.replaceState(null, "", window.location.pathname);
    const storedMemo = readSessionValue(PENDING_MEMO_KEY);
    const storedManifest = readSessionValue(PENDING_MANIFEST_KEY);
    if (storedMemo) setPrimaryMemo(storedMemo);
    setExpectedManifest(storedManifest);
    setPhase("idle");

    if (canceled) {
      setNotice("Payment canceled. The memo remains in this tab, and the source files were not stored.");
    } else if (cs) {
      setPendingSessionId(cs);
      storeSessionValue(PENDING_SESSION_KEY, cs);
      setNotice(
        "Payment received. For privacy, source files were not kept through the redirect. Reattach the exact files listed below, then run with this existing payment - do not pay again.",
      );
    }
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  useEffect(
    () => () => {
      for (const timer of demoTimersRef.current) clearTimeout(timer);
    },
    [],
  );
  /* eslint-enable react-hooks/set-state-in-effect */

  function resetRun() {
    for (const timer of demoTimersRef.current) clearTimeout(timer);
    demoTimersRef.current = [];
    setReport(null);
    setError(null);
    setNotice(null);
    setCurrentStage(null);
    setProgressMessage(null);
    setExpanded(new Set());
  }

  function loadSample() {
    resetRun();
    setPrimaryMemo(SAMPLE_PRIMARY_MEMO);
    setSourceFiles(
      SAMPLE_SOURCE_FILES.map(
        (source) => new File([source.text], source.name, { type: source.type }),
      ),
    );
    setPhase("idle");
    setNotice(`${SAMPLE_SOURCE_PACK_LABEL} loaded. Its free result is bundled and makes no API calls.`);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function runSampleDemo() {
    loadSample();
    setNotice(null);
    setPhase("running");
    STAGE_LABELS.forEach(({ stage, label }, index) => {
      const timer = setTimeout(() => {
        setCurrentStage(stage);
        setProgressMessage(label);
        if (index === STAGE_LABELS.length - 1) {
          setReport(SAMPLE_SOURCE_PACK_REPORT);
          setPhase("done");
        }
      }, index * 220);
      demoTimersRef.current.push(timer);
    });
  }

  async function startCheckout() {
    if (limitError || isBusy) return;
    resetRun();
    setPhase("paying");
    try {
      const manifest = manifestFor(sourceFiles);
      if (
        !storeSessionValue(PENDING_MEMO_KEY, primaryMemo) ||
        !storeSessionValue(PENDING_MANIFEST_KEY, manifest)
      ) {
        throw new Error(
          "This browser blocked checkout recovery storage. Enable session storage so the memo and file manifest can survive the Stripe redirect.",
        );
      }
      setExpectedManifest(manifest);
      const response = await fetch("/api/source-pack/checkout", {
        method: "POST",
        body: buildFormData(primaryMemo, sourceFiles),
      });
      const body = (await response.json()) as {
        url?: string;
        packHash?: string;
        message?: string;
      };
      if (!response.ok || !body.url || !body.packHash) {
        throw new Error(body.message ?? "We couldn't start source-pack checkout.");
      }
      storeSessionValue(PENDING_HASH_KEY, body.packHash);
      window.location.assign(body.url);
    } catch (caught) {
      setPhase("error");
      setError(caught instanceof Error ? caught.message : "We couldn't start checkout.");
    }
  }

  async function runPaidVerification() {
    if (!pendingSessionId || limitError || runningRef.current) return;
    runningRef.current = true;
    resetRun();
    setPhase("running");
    try {
      const response = await fetch("/api/source-pack/audit", {
        method: "POST",
        body: buildFormData(primaryMemo, sourceFiles, pendingSessionId),
      });
      if (!response.body) throw new Error("The source-pack service returned no response stream.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let terminal = false;

      const handleEvent = (event: SourcePackEvent) => {
        if (event.type === "progress") {
          setCurrentStage(event.stage);
          setProgressMessage(event.message);
          return;
        }
        terminal = true;
        if (event.type === "report") {
          setReport(event.report);
          setPhase("done");
          setPendingSessionId(null);
          removeSessionValue(PENDING_MEMO_KEY);
          removeSessionValue(PENDING_SESSION_KEY);
          removeSessionValue(PENDING_HASH_KEY);
          removeSessionValue(PENDING_MANIFEST_KEY);
          return;
        }
        setError(event.message);
        setPhase("error");
        if (!event.retryable) {
          setPendingSessionId(null);
          removeSessionValue(PENDING_SESSION_KEY);
        }
      };

      const parseEvent = (line: string): SourcePackEvent => {
        try {
          return JSON.parse(line) as SourcePackEvent;
        } catch {
          throw new Error("The source-pack service returned an unreadable response.");
        }
      };

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) handleEvent(parseEvent(line));
      }
      buffer += decoder.decode();
      if (buffer.trim()) handleEvent(parseEvent(buffer));
      if (!terminal) {
        setPhase("error");
        setError(
          "The verification stream ended unexpectedly, so the payment state is uncertain. Retry with this existing payment; do not pay again. Contact the site operator with your receipt if Stripe says it was already claimed.",
        );
      }
    } catch {
      setPhase("error");
      setError(
        "We couldn't reach the verification service, so the payment state is uncertain. Retry with this existing payment; do not pay again. Contact the site operator with your receipt if it was already claimed.",
      );
    } finally {
      runningRef.current = false;
    }
  }

  function toggleClaim(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  let expectedFiles: Array<{ name: string; size: number }> = [];
  if (expectedManifest) {
    try {
      expectedFiles = JSON.parse(expectedManifest) as Array<{ name: string; size: number }>;
    } catch {
      expectedFiles = [];
    }
  }

  return (
    <section
      id="source-pack"
      className="scroll-mt-6 rounded-lg border border-primary/40 bg-surface p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">
            Flagship verification
          </p>
          <h2 className="mt-1 text-xl font-semibold">Verify a memo against its source pack</h2>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted">
            Claims come only from the primary memo. Hosted embeddings retrieve a small set of
            candidate source chunks; Anthropic judges scope and contradiction; deterministic code
            rejects any quote that is not present in the parsed source.
          </p>
        </div>
        <span className="rounded-full border border-accent/50 px-3 py-1 text-xs text-accent">
          One-time {PRICE_DISPLAY}
        </span>
      </div>

      <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.65fr)]">
        <div>
          <label htmlFor="source-pack-memo" className="text-sm font-semibold">
            1. Primary memo or proposal
          </label>
          <textarea
            id="source-pack-memo"
            value={primaryMemo}
            onChange={(event) => setPrimaryMemo(event.target.value)}
            disabled={isBusy}
            placeholder="Paste the memo whose claims should be verified..."
            spellCheck={false}
            className="mt-2 h-64 w-full resize-y rounded border border-border-subtle bg-background p-3 text-sm leading-relaxed outline-none placeholder:text-muted focus:border-primary disabled:opacity-60"
          />
          <p className="mt-1 text-right text-xs tabular-nums text-muted">
            {primaryMemo.length.toLocaleString()} / {SOURCE_PACK_LIMITS.maxPrimaryMemoCharacters.toLocaleString()}
          </p>
        </div>

        <div>
          <p className="text-sm font-semibold">
            2. Supporting source files
          </p>
          <label
            htmlFor="source-pack-files"
            className="mt-2 flex cursor-pointer items-center gap-3 rounded border border-dashed border-border-subtle bg-background p-3 text-xs"
          >
            <span className="rounded bg-primary px-3 py-2 font-semibold text-white">
              Choose files
            </span>
            <span className="truncate text-muted">
              {sourceFiles.length > 0
                ? `${sourceFiles.length} source file${sourceFiles.length === 1 ? "" : "s"} selected`
                : "No source files selected"}
            </span>
          </label>
          <input
            ref={fileInputRef}
            id="source-pack-files"
            type="file"
            multiple
            accept=".pdf,.docx,.txt,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/csv"
            disabled={isBusy}
            onChange={(event) => setSourceFiles(Array.from(event.target.files ?? []))}
            className="sr-only"
          />
          <p className="mt-2 text-xs leading-relaxed text-muted">
            PDF, DOCX, TXT, or CSV · up to {SOURCE_PACK_LIMITS.maxSourceFiles} files · {formatBytes(SOURCE_PACK_LIMITS.maxFileBytes)} each · {formatBytes(SOURCE_PACK_LIMITS.maxTotalSourceBytes)} total · {SOURCE_PACK_LIMITS.maxPdfPagesPerFile} pages per PDF / {SOURCE_PACK_LIMITS.maxTotalPdfPages} pages total.
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Parsed-text ceiling: {SOURCE_PACK_LIMITS.maxParsedCharactersPerFile.toLocaleString()} characters per file, {SOURCE_PACK_LIMITS.maxTotalParsedCharacters.toLocaleString()} per pack, and {SOURCE_PACK_LIMITS.maxTotalChunks} retrieval chunks.
          </p>
          {sourceFiles.length > 0 && (
            <ul className="mt-3 space-y-1.5 text-xs">
              {sourceFiles.map((file) => (
                <li key={`${file.name}-${file.size}`} className="flex justify-between gap-3 rounded bg-surface-raised px-2 py-1.5">
                  <span className="truncate text-foreground/90">{file.name}</span>
                  <span className="shrink-0 text-muted">{formatBytes(file.size)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">
            {sourceFiles.length} file{sourceFiles.length === 1 ? "" : "s"} · {formatBytes(totalBytes)} total
          </p>
        </div>
      </div>

      {pendingSessionId && expectedFiles.length > 0 && (
        <div className="mt-5 rounded border border-primary/40 bg-primary/10 p-3 text-sm">
          <p className="font-semibold text-primary">Reattach the exact paid source pack</p>
          <ul className="mt-2 list-inside list-disc text-xs text-foreground/90">
            {expectedFiles.map((file) => (
              <li key={`${file.name}-${file.size}`}>
                {file.name} ({formatBytes(file.size)})
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {isSample ? (
          <button
            onClick={runSampleDemo}
            disabled={isBusy}
            className="rounded bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-40"
          >
            Run free source-pack demo
          </button>
        ) : pendingSessionId ? (
          <button
            onClick={runPaidVerification}
            disabled={!!limitError || isBusy}
            className="rounded bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Run with my existing payment
          </button>
        ) : (
          <button
            onClick={startCheckout}
            disabled={!!limitError || isBusy}
            className="rounded bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {phase === "paying" ? "Validating pack..." : `Verify source pack - ${PRICE_DISPLAY}`}
          </button>
        )}
        <button
          onClick={loadSample}
          disabled={isBusy}
          className="rounded border border-border-subtle px-4 py-2.5 text-sm text-foreground hover:border-primary hover:text-primary disabled:opacity-40"
        >
          Load synthetic sample pack
        </button>
        {isSample && (
          <span className="rounded-full border border-ok/40 px-2.5 py-1 text-xs text-ok">
            Synthetic fixture · no API calls
          </span>
        )}
      </div>

      {limitError && primaryMemo.length + sourceFiles.length > 0 && (
        <p className="mt-3 text-sm text-accent">{limitError}</p>
      )}
      {notice && <p className="mt-3 text-sm text-primary">{notice}</p>}
      <p className="mt-3 max-w-3xl text-xs leading-relaxed text-muted">
        Files are parsed in request memory and are not persisted by Evidence Ledger. Source text
        is sent to Hugging Face only for embeddings; Anthropic receives the memo for claim
        extraction and bounded candidate excerpts for judging. Source files are deliberately not
        stored through the Stripe redirect, so paid packs must be reattached exactly.
      </p>

      {phase === "running" && (
        <div className="mt-6 rounded border border-border-subtle bg-background p-4">
          <p className="text-sm font-semibold">Source-pack verification in progress</p>
          <ol className="mt-3 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
            {STAGE_LABELS.map(({ stage, label }) => {
              const currentIndex = STAGE_LABELS.findIndex((entry) => entry.stage === currentStage);
              const itemIndex = STAGE_LABELS.findIndex((entry) => entry.stage === stage);
              return (
                <li key={stage} className={itemIndex <= currentIndex ? "text-primary" : "text-muted"}>
                  {itemIndex < currentIndex ? "✓" : itemIndex === currentIndex ? "●" : "○"} {label}
                </li>
              );
            })}
          </ol>
          {progressMessage && <p className="mt-3 text-xs text-muted">{progressMessage}</p>}
        </div>
      )}

      {phase === "error" && error && (
        <div className="mt-6 rounded border border-accent/50 bg-accent/10 p-4 text-sm">
          <p className="font-semibold text-accent">Source-pack verification needs attention</p>
          <p className="mt-1 leading-relaxed">{error}</p>
        </div>
      )}

      {phase === "done" && report && (
        <div className="mt-8">
          <div className="rounded border border-primary/40 bg-background p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold text-primary">Source verification summary</h3>
              <span className="text-xs text-muted">Rubric {report.rubricVersion}</span>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {Object.entries(report.summary).map(([status, count]) => (
                <div key={status} className={`rounded border p-3 ${STATUS_STYLE[status as SourcePackStatus]}`}>
                  <p className="text-xl font-semibold tabular-nums">{count}</p>
                  <p className="mt-1 text-xs">{status}</p>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs leading-relaxed text-muted">
              {report.claims.length} claims · {report.metrics.totalTokens.toLocaleString()} Anthropic tokens · {report.metrics.embeddingCalls} embedding calls · {report.metrics.anthropicCalls} Anthropic calls · {(report.metrics.latencyMs / 1000).toFixed(1)}s · estimated ${report.metrics.estimatedCostUsd.toFixed(4)} · {report.metrics.retrievalRetryCount} retrieval retries · exact quotes {report.verifierStats.passed}/{report.verifierStats.checked}
            </p>
            <dl className="mt-4 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <Metric
                label="Token usage"
                value={`${report.metrics.inputTokens.toLocaleString()} input · ${report.metrics.outputTokens.toLocaleString()} output`}
              />
              <Metric
                label="Embedding work"
                value={`${report.metrics.embeddingCalls} calls · ${report.metrics.embeddingTexts} texts`}
              />
              <Metric label="Anthropic API" value={`${report.metrics.anthropicCalls} calls`} />
              <Metric
                label="Measured latency"
                value={`${(report.metrics.latencyMs / 1000).toFixed(1)}s total · ${(report.metrics.embeddingLatencyMs / 1000).toFixed(1)}s embedding · ${(report.metrics.anthropicLatencyMs / 1000).toFixed(1)}s Anthropic`}
              />
              <Metric
                label="Estimated cost"
                value={`$${report.metrics.estimatedCostUsd.toFixed(4)} total · $${report.metrics.anthropicCostUsd.toFixed(4)} Anthropic · $${report.metrics.embeddingCostUsd.toFixed(4)} embedding`}
              />
              <Metric
                label="Retrieval retries"
                value={report.metrics.retrievalRetryCount.toLocaleString()}
              />
            </dl>
            {report.warnings.map((warning) => (
              <p key={warning} className="mt-2 text-xs text-[#d8a030]">{warning}</p>
            ))}
          </div>

          <div className="mt-5 overflow-x-auto rounded border border-border-subtle">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="bg-surface-raised text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-3 font-medium">Claim</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Final deterministic status</th>
                  <th className="px-4 py-3 font-medium">Sources</th>
                </tr>
              </thead>
              <tbody>
                {report.claims.map((claim) => {
                  const open = expanded.has(claim.id);
                  return (
                    <ClaimRows
                      key={claim.id}
                      claim={claim}
                      open={open}
                      onToggle={() => toggleClaim(claim.id)}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-border-subtle bg-surface-raised p-2.5">
      <dt className="font-semibold text-foreground/90">{label}</dt>
      <dd className="mt-1 leading-relaxed text-muted">{value}</dd>
    </div>
  );
}

function ClaimRows({
  claim,
  open,
  onToggle,
}: {
  claim: SourcePackReport["claims"][number];
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr
        onClick={onToggle}
        className="cursor-pointer border-t border-border-subtle hover:bg-surface-raised"
      >
        <td className="px-4 py-3">
          <span className="mr-2 text-xs text-muted">{open ? "▾" : "▸"}</span>
          {claim.claimText}
        </td>
        <td className="whitespace-nowrap px-4 py-3 text-muted">{claim.claimType}</td>
        <td className="px-4 py-3">
          <span className={`inline-block whitespace-nowrap rounded-full border px-2.5 py-1 text-xs ${STATUS_STYLE[claim.status]}`}>
            {claim.status}
          </span>
        </td>
        <td className="px-4 py-3 text-muted">
          {claim.citations.length > 0
            ? Array.from(new Set(claim.citations.map((citation) => citation.filename))).join(", ")
            : "-"}
        </td>
      </tr>
      {open && (
        <tr className="border-t border-border-subtle bg-background/70">
          <td colSpan={4} className="px-4 py-5 sm:px-6">
            <div className="grid gap-6 lg:grid-cols-2">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Exact primary-memo sentence
                </h4>
                <blockquote className="mt-2 border-l-2 border-primary/60 pl-3 text-sm italic">
                  “{claim.sourceSentence}”
                </blockquote>

                <h4 className="mt-5 text-xs font-semibold uppercase tracking-wide text-muted">
                  Judge explanation
                </h4>
                <p className="mt-2 text-sm leading-relaxed">{claim.judgeExplanation}</p>

                {claim.evidenceRequest && (
                  <div className="mt-5 rounded border border-accent/40 bg-accent/10 p-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-accent">
                      Evidence request
                    </h4>
                    <p className="mt-2 text-sm leading-relaxed">{claim.evidenceRequest}</p>
                  </div>
                )}
              </div>

              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Deterministically verified source quotes
                </h4>
                {claim.citations.length > 0 ? (
                  <ul className="mt-2 space-y-3">
                    {claim.citations.map((citation) => (
                      <li key={`${citation.chunkId}-${citation.quote}`} className="rounded border border-ok/30 bg-ok/5 p-3">
                        <p className="text-xs font-semibold text-ok">
                          {citation.filename} · {citation.pageNumber ? `page ${citation.pageNumber}` : citation.sectionId}
                        </p>
                        <blockquote className="mt-2 border-l-2 border-ok/60 pl-3 text-sm italic leading-relaxed">
                          “{citation.quote}”
                        </blockquote>
                        <p className="mt-2 text-[11px] uppercase tracking-wide text-ok">
                          Exact match verified
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-sm text-muted">No verified source quote rendered.</p>
                )}

                <h4 className="mt-5 text-xs font-semibold uppercase tracking-wide text-muted">
                  Retrieval attempts
                </h4>
                <ol className="mt-2 space-y-3">
                  {claim.retrievalAttempts.map((attempt) => (
                    <li key={attempt.attempt} className="rounded border border-border-subtle p-3 text-xs">
                      <p className="font-semibold text-primary">
                        Attempt {attempt.attempt}: {attempt.strategy.replaceAll("_", " ")}
                      </p>
                      <p className="mt-1 text-foreground/90">Query: {attempt.query}</p>
                      {attempt.alternateTerms && attempt.alternateTerms.length > 0 && (
                        <p className="mt-1 text-muted">Alternate terms: {attempt.alternateTerms.join(", ")}</p>
                      )}
                      {attempt.targetFileNames && attempt.targetFileNames.length > 0 && (
                        <p className="mt-1 text-muted">Target files: {attempt.targetFileNames.join(", ")}</p>
                      )}
                      <p className="mt-1 text-muted">
                        Candidates: {attempt.candidateChunkIds.length} · {attempt.latencyMs}ms · {attempt.reason}
                      </p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
