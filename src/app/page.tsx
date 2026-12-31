"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import AssumptionMap from "./AssumptionMap";
import { buildCitationIndex, CitationMarkers, CitationQuote, VerifiedSourceList, type AuditSource } from "./CitationMarker";
import {
  CommandPalette, KeyboardShortcuts, LANDING_COMMAND_PARAM, LANDING_COMMANDS, useCommandShortcuts,
  type CommandEntry, type LandingCommand,
} from "./CommandPalette";
import OutsideEvidence from "./OutsideEvidence";
import SpreadsheetLink from "./SpreadsheetLink";
import { BACKGROUND_JOB_KEY, clearBackgroundJobId, waitForNextJobPoll, withBackgroundJobLock } from "@/lib/backgroundJobClient";
import { BACKGROUND_JOB_THRESHOLD_CHARS, MAX_DOCUMENT_CHARS, PRICE_DISPLAY } from "@/lib/config";
import sampleAuditFixture from "@/lib/fixtures/sample-audit.json";
import type { PublicAuditJob } from "@/lib/jobs";
import { parseExportedReport } from "@/lib/reportData";
import { compareReports, type ReportDiff } from "@/lib/reportDiff";
import { SAMPLE_DOCUMENT, SAMPLE_EXCERPT, SAMPLE_LABEL } from "@/lib/sample";
import {
  buildPlainTextSegments,
  type CitationLocation,
  type ParsedDocument,
  type SourceSegment,
} from "@/lib/sourceSegments";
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
const SUPPORT_SEARCH_LABELS = ["Semantic", "Adversarial", "Section sweep"];

// Replay pacing for the precomputed demo (ms per pass; ~7s total).

// Two findings from that stored report, shown on the page before anyone clicks.
const DEMO_CONTRADICTION = DEMO_REPORT.claims.find((claim) => claim.contradiction);
const DEMO_ABSENCE = DEMO_REPORT.claims.find((claim) => claim.absence);

const DEMO_PASS_DURATIONS_MS = [1100, 700, 1100, 1100, 500, 1500, 900];

const PENDING_DOC_KEY = "el-pending-document";
const PENDING_SESSION_KEY = "el-pending-session";
const CHECKOUT_RETURN_KEY = "el-checkout-return";
const DELETE_MY_DATA = Symbol("delete-my-data");

type UploadDetails = Pick<ParsedDocument, "fileName" | "format" | "warnings">;
type ExportFormat = "docx" | "pdf" | "csv" | "json";

type PassState = "pending" | "running" | "done";
type Phase = "idle" | "paying" | "running" | "done" | "error";
type SortMode = "rank" | "impact-desc" | "impact-asc" | "severity";
type ClaimFilters = { status: DerivedStatus | ""; type: LedgerClaim["type"] | ""; impact: DecisionImpact | "" };

const IMPACT_ORDER: Record<DecisionImpact, number> = { high: 0, medium: 1, low: 2 };
const IMPACT_LABELS: Record<DecisionImpact, string> = { high: "High", medium: "Medium", low: "Low" };
const DEFAULT_FILTERS: ClaimFilters = { status: "", type: "", impact: "" };
const STATUS_ORDER: DerivedStatus[] = ["Contradicted", "No support found", "Weakly supported", "Supported", "Opinion (not scoreable)"];
const SORT_LABELS: Record<SortMode, string> = {
  rank: "Rank", "impact-desc": "Impact (High → Low)", "impact-asc": "Impact (Low → High)", severity: "Status severity",
};

const STATUS_STYLE: Record<DerivedStatus, string> = {
  Supported: "text-ok border-ok/40 bg-ok/10",
  "Weakly supported": "text-[#d8a030] border-[#d8a030]/40 bg-[#d8a030]/10",
  "No support found": "text-accent border-accent/40 bg-background",
  Contradicted: "text-accent border-accent/60 bg-background",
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

function readBackgroundJobId(): string | null {
  try { return localStorage.getItem(BACKGROUND_JOB_KEY); } catch { return null; }
}

function storeBackgroundJobId(id: string): boolean {
  try {
    localStorage.setItem(BACKGROUND_JOB_KEY, id);
    return true;
  } catch {
    return false;
  }
}

function jobUrl(id: string) {
  return `/api/jobs/${encodeURIComponent(id)}`;
}

function subscribeToConnection(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function downloadFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function claimMatches(claim: LedgerClaim, { status, type, impact }: ClaimFilters) {
  return (!status || claim.status === status) && (!type || claim.type === type) &&
    (!impact || claim.rubric.decisionImpact === impact);
}

function claimToggleId(claimId: string) {
  return `claim-toggle-${claimId}`;
}

export default function Home() {
  const router = useRouter();
  const [document, setDocument] = useState("");
  const [sourceSegments, setSourceSegments] = useState<SourceSegment[] | null>(null);
  const [upload, setUpload] = useState<UploadDetails | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [reportSource, setReportSource] = useState<AuditSource | null>(null);
  const [citationLocations, setCitationLocations] = useState<CitationLocation[] | null>(null);
  const [uploadCheckoutOpen, setUploadCheckoutOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [resumedJob, setResumedJob] = useState(false);
  const [retryingAudit, setRetryingAudit] = useState(false);
  const [passStates, setPassStates] = useState<PassState[]>(Array(7).fill("pending"));
  const [report, setReport] = useState<LedgerReport | null>(null);
  const [previousReport, setPreviousReport] = useState<LedgerReport | null>(null);
  const [importedReport, setImportedReport] = useState<LedgerReport | null>(null);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [deletionNotice, setDeletionNotice] = useState("");
  const [isDemoResult, setIsDemoResult] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkoutFailed, setCheckoutFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>("rank");
  const [filters, setFilters] = useState<ClaimFilters>(DEFAULT_FILTERS);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [rubricOpen, setRubricOpen] = useState(false);
  const [keyboardDialog, setKeyboardDialog, showKeyboardHints] = useCommandShortcuts();
  const [jumpRequest, setJumpRequest] = useState<{ id: string } | null>(null);
  const online = useSyncExternalStore(subscribeToConnection, () => navigator.onLine, () => true);
  const runningRef = useRef(false);
  const demoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const auditSectionRef = useRef<HTMLDivElement>(null);
  const checkoutCleanupRef = useRef<(() => void) | null>(null);
  const lastCompletedReportRef = useRef<LedgerReport | null>(null);
  const dataControllerRef = useRef<AbortController | null>(null);
  const activeJobRef = useRef<string | null>(null);
  const heldJobRef = useRef<string | null>(null);
  const knownJobIdsRef = useRef(new Set<string>());
  useEffect(() => () => {
    dataControllerRef.current?.abort();
    dataControllerRef.current = null;
    runningRef.current = false;
    checkoutCleanupRef.current?.();
  }, []);
  useEffect(() => {
    if (!jumpRequest) return;
    const toggle = window.document.getElementById(claimToggleId(jumpRequest.id));
    toggle?.focus({ preventScroll: true });
    toggle?.scrollIntoView({ block: "center" });
  }, [jumpRequest]);

  const overLimit = document.length > MAX_DOCUMENT_CHARS;
  const isSample = document === SAMPLE_DOCUMENT;
  const isEmpty = document.trim().length === 0;
  const busy = uploading || comparing || Boolean(exporting) || Boolean(activeJobId) || phase === "running" || phase === "paying";
  const canAct = online && !isEmpty && !overLimit && !busy;
  const comparisonReport = importedReport ?? previousReport;
  const diff = useMemo(() => report && comparisonReport ? compareReports(comparisonReport, report) : null,
    [comparisonReport, report]);
  const citationIndex = useMemo(() => buildCitationIndex(report?.claims ?? [], reportSource), [report, reportSource]);

  // Handle returning from Stripe Checkout (?cs=...) or a canceled payment.
  // One-time hydration from the URL and sessionStorage (external systems);
  // the synchronous setState here is the intended way to restore that state.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const restorePendingState = () => {
      if (activeJobRef.current) return;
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
    const cs = params.get("cs");
    const canceled = params.get("canceled");
    const checkoutReturn = readSessionValue(CHECKOUT_RETURN_KEY);
    if (checkoutReturn && (cs || canceled)) {
      removeSessionValue(CHECKOUT_RETURN_KEY);
      removeSessionValue(PENDING_DOC_KEY);
      removeSessionValue(PENDING_SESSION_KEY);
      const channel = new BroadcastChannel(checkoutReturn);
      channel.postMessage(cs);
      channel.close();
      window.close();
      return () => window.removeEventListener("pageshow", restorePendingState);
    }
    if (!cs && !canceled) {
      const jobId = readBackgroundJobId();
      if (jobId) void resumeBackgroundAudit(jobId);
      else restorePendingState();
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
    setReportSource(null);
    setCitationLocations(null);
    setImportedReport(null);
    setComparisonError(null);
    setExportError(null);
    setError(null);
    setCheckoutFailed(false);
    setNotice(null);
    setExpanded(new Set());
    setFilters(DEFAULT_FILTERS);
    setSortMode("rank");
    setPassStates(Array(7).fill("pending"));
    setResumedJob(false);
    setRetryingAudit(false);
    if (demoTimerRef.current) {
      clearTimeout(demoTimerRef.current);
      demoTimerRef.current = null;
    }
  }

  function dataSignal(): AbortSignal {
    dataControllerRef.current ??= new AbortController();
    return dataControllerRef.current.signal;
  }

  function completeReport(result: LedgerReport, source: AuditSource | null) {
    setPreviousReport(lastCompletedReportRef.current);
    lastCompletedReportRef.current = result;
    setReportSource(source);
    setReport(result);
    setPhase("done");
  }

  function deleteMyData() {
    const jobIds = new Set(knownJobIdsRef.current);
    knownJobIdsRef.current.clear();
    dataControllerRef.current?.abort(DELETE_MY_DATA);
    dataControllerRef.current = null;
    checkoutCleanupRef.current?.();
    for (const key of [PENDING_DOC_KEY, PENDING_SESSION_KEY, CHECKOUT_RETURN_KEY]) {
      removeSessionValue(key);
      try { localStorage.removeItem(key); } catch { /* Storage may be blocked. */ }
    }
    const { pathname, hash } = window.location;
    window.history.replaceState(null, "", pathname + hash);
    resetRun();
    editDocument("");
    runningRef.current = false;
    lastCompletedReportRef.current = null;
    setPreviousReport(null);
    setIsDemoResult(false);
    setPendingSessionId(null);
    activeJobRef.current = null;
    setActiveJobId(null);
    setUploadCheckoutOpen(false);
    setUploading(false);
    setComparing(false);
    setExporting(null);
    setRubricOpen(false);
    setPhase("idle");
    setDeletionNotice("Your document, reports, and checkout recovery data were cleared from this tab. Downloaded files and payments were not changed.");
    if (jobIds.size) {
      void Promise.all(Array.from(jobIds, (jobId) => {
        const purge = async () => {
          forgetBackgroundJobId(jobId);
          const response = await fetch(jobUrl(jobId), { method: "DELETE", keepalive: true });
          if (!response.ok) throw new Error();
        };
        return heldJobRef.current === jobId ? purge() : withBackgroundJobLock(jobId, purge);
      })).catch(() => {
        setDeletionNotice((current) => current ? `${current} We couldn't confirm deletion of the server's temporary job record; it expires automatically.` : current);
      });
    }
  }

  function editDocument(text: string) {
    setDocument(text);
    setSourceSegments(null);
    setUpload(null);
    setUploadError(null);
    setDeletionNotice("");
  }

  async function uploadDocument(file: File) {
    const signal = dataSignal();
    setUploadError(null);
    setDeletionNotice("");
    if (!/\.(pdf|docx|pptx|xlsx|txt)$/i.test(file.name)) {
      setUploadError("Choose a PDF, DOCX, PPTX, XLSX, or TXT file.");
      return;
    }
    if (!file.size) {
      setUploadError("The file is empty.");
      return;
    }
    setUploading(true);
    let TextLimitError: typeof import("@/lib/documentParser").ExtractedTextLimitError | undefined;
    try {
      const { parseDocumentBuffer, ExtractedTextLimitError } = await import("@/lib/documentParser");
      TextLimitError = ExtractedTextLimitError;
      if (signal.aborted) return;
      const buffer = await file.arrayBuffer();
      if (signal.aborted) return;
      const { fileName, format, warnings, text, segments } = await parseDocumentBuffer(new Uint8Array(buffer), file.name);
      if (signal.aborted) return;
      if (!text.trim()) {
        setUploadError("No readable text was found. For a scanned PDF, upload a text-searchable copy or paste the text.");
        return;
      }
      setDocument(text);
      setSourceSegments(segments);
      setUpload({ fileName, format, warnings });
      setNotice(null);
      if (reportSource?.text === text) setReportSource({ text, segments });
    } catch (error) {
      if (!signal.aborted) setUploadError(TextLimitError && error instanceof TextLimitError
        ? error.message
        : "We couldn't read this file. Check that it opens, isn't encrypted, and uses a supported format.");
    } finally {
      if (!signal.aborted) setUploading(false);
    }
  }

  async function importPreviousReport(file: File) {
    const signal = dataSignal();
    setComparisonError(null);
    setComparing(true);
    try {
      const previous = parseExportedReport(await file.text());
      if (signal.aborted) return;
      if (previous) setImportedReport(previous);
      else setComparisonError("This isn't a readable Evidence Ledger JSON report. Choose a report exported with Export JSON.");
    } catch {
      if (!signal.aborted) setComparisonError("We couldn't read the selected report. Select the file again.");
    } finally {
      if (!signal.aborted) setComparing(false);
    }
  }

  async function exportReport(format: ExportFormat) {
    if (!report || exporting) return;
    const signal = dataSignal();
    const name = isDemoResult ? "evidence-ledger-synthetic-sample" : "evidence-ledger-report";
    setExportError(null);
    setExporting(format);
    try {
      let blob: Blob;
      if (format === "json") {
        blob = new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" });
      } else {
        const { reportToCsv, reportToDocxBytes, reportToPdfBytes } = await import("@/lib/exporters");
        if (signal.aborted) return;
        if (format === "csv") blob = new Blob([reportToCsv(report)], { type: "text/csv;charset=utf-8" });
        else {
          const bytes = await (format === "docx" ? reportToDocxBytes(report) : reportToPdfBytes(report));
          const type = format === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/pdf";
          blob = new Blob([new Uint8Array(bytes)], { type });
        }
      }
      if (!signal.aborted) downloadFile(blob, `${name}.${format}`);
    } catch {
      if (!signal.aborted) setExportError("We couldn't export the report. Try again or choose another format.");
    } finally {
      if (!signal.aborted) setExporting(null);
    }
  }

  // Free demo: replays the bundled precomputed audit result through the
  // normal UI. No network calls - the fixture ships with the page.
  function runDemo() {
    if (runningRef.current || busy) return;
    resetRun();
    editDocument(SAMPLE_DOCUMENT);
    setIsDemoResult(true);
    setPhase("running");
    scrollToAuditSection();
    const advance = (pass: number) => {
      setPassStates(PASS_LABELS.map((_, index) => index < pass ? "done" : index === pass ? "running" : "pending"));
      if (pass < DEMO_PASS_DURATIONS_MS.length) {
        demoTimerRef.current = setTimeout(() => advance(pass + 1), DEMO_PASS_DURATIONS_MS[pass]);
      } else {
        completeReport(DEMO_REPORT, { text: SAMPLE_DOCUMENT, segments: buildPlainTextSegments(SAMPLE_DOCUMENT) });
      }
    };
    advance(0);
  }

  function scrollToAuditSection() {
    auditSectionRef.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      block: "start",
    });
  }

  // Paid flow step 1: stash the document in this tab, send only its hash to
  // the server, and hand off to Stripe's hosted checkout page.
  async function startCheckout() {
    if (!canAct) return;
    const signal = dataSignal();
    const uploadedSource = sourceSegments;
    let popup: Window | null = null;
    resetRun();
    setPhase("paying");
    try {
      if (!storeSessionValue(PENDING_DOC_KEY, document)) {
        setCheckoutFailed(true);
        setError(
          "This browser blocked checkout recovery storage. Enable session storage and try again so your document can survive the Stripe redirect.",
        );
        setPhase("error");
        return;
      }
      if (uploadedSource || lastCompletedReportRef.current) {
        popup = window.open("about:blank", "_blank");
        if (!popup) {
          setCheckoutFailed(true);
          setError("Allow the checkout window to open and try again. Keeping this tab open preserves your source locations and draft comparison.");
          setPhase("error");
          return;
        }
        popup.opener = null;
        const returnChannel = `el-checkout-${crypto.randomUUID()}`;
        popup.sessionStorage.setItem(CHECKOUT_RETURN_KEY, returnChannel);
        popup.sessionStorage.removeItem(PENDING_DOC_KEY);
        popup.sessionStorage.removeItem(PENDING_SESSION_KEY);
        const channel = new BroadcastChannel(returnChannel);
        const checkoutWindow = popup;
        checkoutCleanupRef.current = () => {
          channel.close();
          checkoutWindow.close();
          checkoutCleanupRef.current = null;
        };
        channel.onmessage = ({ data }) => {
          if (signal.aborted) return;
          checkoutCleanupRef.current?.();
          setUploadCheckoutOpen(false);
          if (typeof data === "string" && data) {
            setPendingSessionId(data);
            storeSessionValue(PENDING_SESSION_KEY, data);
            void runPaidAudit(document, data, uploadedSource);
          } else {
            setPhase("idle");
            setNotice("Payment canceled. Your document is still in the editor.");
          }
        };
      }
      const docHash = await sha256Hex(document);
      if (signal.aborted) return;
      const response = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ docHash, docChars: document.length }),
        signal,
      });
      const body = (await response.json()) as { url?: string; message?: string };
      if (signal.aborted) return;
      if (!response.ok || !body.url) {
        checkoutCleanupRef.current?.();
        setCheckoutFailed(true);
        setError(body.message ?? "We couldn't start checkout. Please try again.");
        setPhase("error");
        return;
      }
      if (popup) {
        popup.location.replace(body.url);
        setUploadCheckoutOpen(true);
      } else {
        window.location.assign(body.url);
      }
    } catch {
      if (signal.aborted) return;
      checkoutCleanupRef.current?.();
      popup?.close();
      setCheckoutFailed(true);
      setPhase("error");
      setError("We couldn't start checkout. Your document is still in the editor. Please try again.");
    }
  }

  // Retry path for a paid session when the document had to be re-pasted.
  async function retryPaidAudit() {
    if (!pendingSessionId || !canAct) return;
    await runPaidAudit(document, pendingSessionId, sourceSegments);
  }

  function trackBackgroundJob(id: string | null) {
    const previous = activeJobRef.current;
    activeJobRef.current = id;
    setActiveJobId(id);
    if (id) {
      knownJobIdsRef.current.add(id);
      return storeBackgroundJobId(id);
    }
    if (previous) forgetBackgroundJobId(previous);
    return true;
  }

  function forgetBackgroundJobId(id: string) {
    try { clearBackgroundJobId(localStorage, id); } catch { /* Storage may be blocked. */ }
  }

  function followBackgroundJob(id: string, signal: AbortSignal, run: () => Promise<void>) {
    return withBackgroundJobLock(id, async () => {
      if (signal.aborted) return;
      heldJobRef.current = id;
      try {
        await run();
      } finally {
        if (heldJobRef.current === id) heldJobRef.current = null;
      }
    });
  }

  function clearPaymentRecovery() {
    setPendingSessionId(null);
    removeSessionValue(PENDING_DOC_KEY);
    removeSessionValue(PENDING_SESSION_KEY);
  }

  async function pollBackgroundJob(id: string, source: AuditSource | null, signal: AbortSignal) {
    try {
      while (!signal.aborted) {
        const response = await fetch(jobUrl(id), { cache: "no-store", signal });
        if (signal.aborted) return;
        if (response.status === 404) {
          trackBackgroundJob(null);
          setNotice(null);
          setError("This background audit was not found or has expired. If you paid and did not receive a report, keep your receipt and contact the site operator.");
          setPhase("error");
          return;
        }
        if (!response.ok) throw new Error();
        const job = await response.json() as PublicAuditJob;
        if (signal.aborted) return;
        if (job.status === "completed" && job.report) {
          trackBackgroundJob(null);
          setNotice(null);
          completeReport(job.report, source);
          return;
        }
        if (job.status === "failed_refunded" || job.status === "failed_refund_error") {
          trackBackgroundJob(null);
          setNotice(null);
          setError([job.error ?? "The background audit failed.", job.refundId ? `Refund reference: ${job.refundId}.` : ""].filter(Boolean).join(" "));
          setPhase("error");
          return;
        }
        setRetryingAudit(job.attempt === 2);
        setPassStates(PASS_LABELS.map((_, i) => i + 1 < job.currentPass ? "done" : i + 1 === job.currentPass ? "running" : "pending"));
        await waitForNextJobPoll(signal);
      }
    } catch {
      if (signal.aborted) return;
      setError("We couldn't check this background audit. Reconnect to check again; do not pay twice.");
      setPhase("error");
    }
  }

  async function resumeBackgroundAudit(id: string) {
    if (runningRef.current) return;
    const signal = dataSignal();
    runningRef.current = true;
    try {
      await followBackgroundJob(id, signal, async () => {
        resetRun();
        trackBackgroundJob(id);
        clearPaymentRecovery();
        setIsDemoResult(false);
        setResumedJob(true);
        setPhase("running");
        await pollBackgroundJob(id, null, signal);
      });
    } catch {
      if (signal.aborted) return;
      setError("We couldn't reconnect to this background audit. Do not pay again.");
      setPhase("error");
    } finally {
      if (!signal.aborted) runningRef.current = false;
    }
  }

  // Paid flow step 2 (after returning from Stripe): background job or stream.
  async function runPaidAudit(doc: string, checkoutSessionId: string, segments: SourceSegment[] | null = null) {
    if (runningRef.current) return;
    if (!navigator.onLine) {
      setError("Your existing payment is available to retry when you're back online. Do not pay again.");
      setPhase("error");
      return;
    }
    const signal = dataSignal();
    runningRef.current = true;
    resetRun();
    setIsDemoResult(false);
    setPhase("running");
    setPendingSessionId(checkoutSessionId);
    storeSessionValue(PENDING_SESSION_KEY, checkoutSessionId);
    scrollToAuditSection();
    const source = { text: doc, segments: segments ?? buildPlainTextSegments(doc) };
    try {
      if (doc.length >= BACKGROUND_JOB_THRESHOLD_CHARS) {
        const background = await fetch("/api/jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ document: doc, checkoutSessionId }),
        });
        const job = await background.json() as Partial<PublicAuditJob> & {
          backgroundUnavailable?: boolean; message?: string; canRetryPayment?: boolean;
        };
        if (signal.aborted) {
          if (background.status === 202 && job.jobId) {
            if (signal.reason === DELETE_MY_DATA) {
              void fetch(jobUrl(job.jobId), { method: "DELETE", keepalive: true }).catch(() => {});
            } else if (!readBackgroundJobId()) {
              storeBackgroundJobId(job.jobId);
            }
          }
          return;
        }
        if (background.ok && job.jobId) {
          const jobId = job.jobId;
          clearPaymentRecovery();
          const followed = await followBackgroundJob(jobId, signal, async () => {
            const stored = trackBackgroundJob(jobId);
            setNotice(stored ? "Background audit started. You can close this tab and return within 30 minutes."
              : "Background audit started. Browser storage is unavailable, so keep this tab open to see the result.");
            await pollBackgroundJob(jobId, source, signal);
          });
          if (!followed && !signal.aborted) {
            setError("This background audit is open in another tab. Do not pay again.");
            setPhase("error");
          }
          return;
        }
        if (!(background.status === 503 && job.backgroundUnavailable)) {
          setError(job.message ?? "We couldn't start the background audit. Retry with your existing payment; do not pay twice.");
          if (job.canRetryPayment === false) clearPaymentRecovery();
          setPhase("error");
          return;
        }
        setNotice("Background audits aren't available on this server. Keep this tab open while the audit runs.");
      }
      const response = await fetch("/api/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document: doc, checkoutSessionId }),
        signal,
      });
      if (signal.aborted) return;
      if (!response.body) throw new Error("No response stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sawTerminal = false;

      const handleEvent = (event: AuditEvent) => {
        if (signal.aborted) return;
        if (event.type === "pass") {
          setPassStates((prev) => {
            const next = [...prev];
            next[event.pass - 1] = event.state === "start" ? "running" : "done";
            return next;
          });
          return;
        }
        if (event.type === "retry") {
          setRetryingAudit(true);
          setPassStates(Array(7).fill("pending"));
          return;
        }
        if (event.type === "result") {
          completeReport(event.report, source);
          sawTerminal = true;
          clearPaymentRecovery();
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
        if (signal.aborted) return;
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
            ? "The audit stream ended unexpectedly. Your existing payment is still available to retry; do not pay again."
            : "The audit service could not verify this request. Your existing payment is still available to retry; do not pay again.",
        );
        setPhase("error");
      }
    } catch {
      if (signal.aborted) return;
      setError(
        "We couldn't reach the audit service. Your document and existing payment are still available in this tab - please try again, and do not pay twice.",
      );
      setPhase("error");
    } finally {
      if (!signal.aborted) runningRef.current = false;
    }
  }

  const visibleClaims = useMemo(() => {
    const matching = report?.claims.filter((claim) => claimMatches(claim, filters)) ?? [];
    if (sortMode === "rank") return matching;
    if (sortMode === "severity") {
      return matching.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
    }
    const dir = sortMode === "impact-desc" ? 1 : -1;
    return matching.sort(
      (a, b) =>
        dir * (IMPACT_ORDER[a.rubric.decisionImpact] - IMPACT_ORDER[b.rubric.decisionImpact]),
    );
  }, [report, filters, sortMode]);
  const statusCounts = useMemo(() => {
    const counts = new Map<DerivedStatus, number>();
    for (const claim of report?.claims ?? []) counts.set(claim.status, (counts.get(claim.status) ?? 0) + 1);
    return counts;
  }, [report]);
  const claimTypes = useMemo(() => [...new Set(report?.claims.map(({ type }) => type))].sort(), [report]);
  const hasFilters = Boolean(filters.status || filters.type || filters.impact);

  function cycleSort() {
    setSortMode((mode) => mode === "impact-desc" ? "impact-asc" : mode === "impact-asc" ? "rank" : "impact-desc");
  }

  function jumpToEditor() {
    window.document.getElementById("audit-document")?.focus();
  }

  function loadExample(text: string) {
    editDocument(text);
    setNotice(null);
  }

  function jumpToClaim(claim: LedgerClaim) {
    if (!claimMatches(claim, filters)) setFilters(DEFAULT_FILTERS);
    setExpanded((current) => new Set(current).add(claim.id));
    setJumpRequest({ id: claim.id });
  }

  const landingActions: Record<LandingCommand, () => void> = {
    demo: runDemo,
    sample: () => {
      if (busy || runningRef.current) return;
      loadExample(SAMPLE_DOCUMENT);
      jumpToEditor();
    },
    editor: jumpToEditor,
    rubric: () => setRubricOpen(true),
  };
  const runLandingCommand = useEffectEvent((id: LandingCommand) => landingActions[id]());
  useEffect(() => {
    const url = new URL(window.location.href);
    const command = LANDING_COMMANDS.find(({ id }) => id === url.searchParams.get(LANDING_COMMAND_PARAM));
    if (!command) return;
    const frame = requestAnimationFrame(() => {
      url.searchParams.delete(LANDING_COMMAND_PARAM);
      window.history.replaceState(null, "", url);
      runLandingCommand(command.id);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const paletteEntries: CommandEntry[] = keyboardDialog === "palette" ? [
    ...LANDING_COMMANDS.map((command) => ({
      ...command,
      disabled: busy && (command.id === "demo" || command.id === "sample"),
      action: landingActions[command.id],
    })),
    ...(!busy ? [{ id: "accuracy", label: "View Accuracy page", keywords: "evaluation", action: () => router.push("/accuracy") }] : []),
    ...(report?.claims ?? []).map((claim) => ({
      id: `claim-${claim.id}`, label: claim.text, keywords: `${claim.status} ${claim.type} ${claim.rubric.decisionImpact}`,
      detail: (
        <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className={`rounded-full border px-2 ${STATUS_STYLE[claim.status]}`}>{claim.status}</span>
          <span>{IMPACT_LABELS[claim.rubric.decisionImpact]} impact</span>
        </span>
      ),
      action: () => jumpToClaim(claim),
    })),
  ] : [];

  function toggleRow(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const hasRetrySession = !!pendingSessionId;
  const canRetry = checkoutFailed ? !isSample && canAct : hasRetrySession ? canAct : !!activeJobId && online;

  function retry() {
    if (!canRetry) return;
    if (checkoutFailed) void startCheckout();
    else if (hasRetrySession) void retryPaidAudit();
    else if (activeJobId) void resumeBackgroundAudit(activeJobId);
  }

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-5 py-8 sm:px-6 sm:py-10 xl:max-w-6xl">
      {/* ---------- Header ---------- */}
      <header className="mb-10 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-foreground">
          Evidence Ledger
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => setRubricOpen(true)}
            className="inline-flex min-h-[44px] items-center rounded border border-primary/50 px-3 text-xs font-medium text-primary hover:bg-primary/10">Rubric v1.0</button>
          <button type="button" onClick={() => setKeyboardDialog("palette")}
            aria-label="Search" title={showKeyboardHints ? "Search (Ctrl+K / Cmd+K)" : undefined}
            className="inline-flex size-[44px] items-center justify-center rounded text-muted hover:bg-primary/10 hover:text-primary">
            <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m16 16 4 4" />
            </svg>
          </button>
        </div>
      </header>

      {/* ---------- Hero ---------- */}
      <section className="mb-12">
        <h1 className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
          Before you approve it, <span className="text-primary">verify it</span>.
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-relaxed text-foreground/90">
          Evidence Ledger is for the person who has to sign off on a document they didn&rsquo;t
          write. Paste it, and a seven-pass audit extracts the claims a reviewer would want
          verified, hunts the document itself for real corroboration, and returns a
          claim-by-claim ledger — every quoted passage checked character for character by
          deterministic code.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            onClick={runDemo}
            disabled={busy}
            className="rounded bg-primary px-5 py-2.5 text-sm font-semibold text-background hover:brightness-110 disabled:opacity-40"
          >
            Watch the free demo
          </button>
          <button
            onClick={jumpToEditor}
            className="rounded border border-accent/60 px-5 py-2.5 text-sm font-semibold text-accent hover:bg-accent/10"
          >
            Audit your document — {PRICE_DISPLAY}
          </button>
        </div>
        <p className="mt-3 max-w-3xl text-xs text-muted">
          The demo replays a precomputed audit of a synthetic sample memo — free, no signup. Paid
          audits run live on your document.
        </p>
      </section>

      <SampleFindings onRunDemo={runDemo} busy={busy} />

      {/* ---------- How it works ---------- */}
      <section className="mb-12 grid gap-4 sm:grid-cols-3">
        <h2 className="sr-only">How it works</h2>
        <StepCard
          n="1"
          title="Paste"
          body={`Up to ${MAX_DOCUMENT_CHARS.toLocaleString()} characters. Processed in memory and never stored on our servers.`}
        />
        <StepCard
          n="2"
          title="Seven-pass audit"
          body="Claims are extracted and classified, hunted for supporting passages in three independent searches, judged against a fixed rubric (v1.0), and checked for internal contradictions."
        />
        <StepCard
          n="3"
          title="Evidence ledger"
          body={`Every flag points to verbatim, machine-verified quotes — or to a documented absence: “${ABSENCE_STATEMENT}”`}
        />
      </section>

      {/* ---------- Differentiator ---------- */}
      <section className="mb-12 rounded-lg border border-primary/30 bg-surface p-5">
        <h2 className="text-base font-semibold">What a chatbot critique cannot promise</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-foreground/90">
          A chatbot can assert anything about your document; nothing checks it. Here, every
          quoted citation is verified character for character against your document by
          deterministic code — not by a model — and anything the verifier cannot confirm never
          renders. The ledger also never calls a claim &ldquo;false&rdquo;: a claim without
          backing is reported as exactly what we know —{" "}
          <span className="text-accent">&ldquo;{ABSENCE_STATEMENT}&rdquo;</span> — after three
          independent search passes came up empty.
        </p>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">
          Statuses are assigned by a tested, deterministic function, never by the model:{" "}
          <span className="text-foreground/90">
            Supported · Weakly supported · No support found · Contradicted · Opinion (not
            scoreable)
          </span>
          . The full scoring rubric is public —{" "}
          <button onClick={() => setRubricOpen(true)} className="text-primary underline">
            Rubric v1.0
          </button>
          .
        </p>
      </section>

      {/* ---------- Tool ---------- */}
      <section
        ref={auditSectionRef}
        className="scroll-mt-6 rounded-lg border border-border-subtle bg-surface p-4"
      >
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold">
            <label htmlFor="audit-document">Audit a document</label>
          </h2>
          <span className="text-xs text-muted">
            One-time {PRICE_DISPLAY} per audit · no account · never stored on our servers ·{" "}
            <Link href="/accuracy" className="underline underline-offset-2 hover:text-primary">accuracy not yet benchmarked</Link>
          </span>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <p className="text-xs font-semibold text-muted">Try a synthetic example</p>
          {([
            ["Synthetic · Meridian Analytics memo (full)", () => loadExample(SAMPLE_DOCUMENT)],
            ["Synthetic · Short excerpt (3 sections)", () => loadExample(SAMPLE_EXCERPT)],
            ["Synthetic · Watch free demo replay", runDemo],
          ] as const).map(([label, action]) => (
            <button key={label} type="button" onClick={action} disabled={busy}
              className="min-h-9 rounded-full border border-primary/40 bg-background px-3 text-left text-xs font-medium text-primary hover:bg-primary/10 disabled:opacity-40">
              {label}
            </button>
          ))}
        </div>
        <textarea
          id="audit-document"
          value={document}
          onChange={(e) => editDocument(e.target.value)}
          readOnly={uploading || uploadCheckoutOpen}
          placeholder="Paste the document to audit…"
          spellCheck={false}
          className="h-56 w-full resize-y rounded border border-border-subtle bg-background p-3 text-sm leading-relaxed outline-none placeholder:text-muted focus:border-primary"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {isSample ? (
            <button
              onClick={runDemo}
              disabled={busy}
              className="rounded bg-primary px-5 py-2 text-sm font-semibold text-background hover:brightness-110 disabled:opacity-40"
            >
              Run free demo replay
            </button>
          ) : (
            <button
              onClick={startCheckout}
              disabled={!canAct}
              className="rounded bg-accent px-5 py-2 text-sm font-semibold text-background hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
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
          {(isSample || document === SAMPLE_EXCERPT) && (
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
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="relative inline-flex rounded border border-border-subtle px-4 py-2 text-sm focus-within:outline-2 focus-within:outline-primary has-disabled:opacity-40">
            <span>{uploading ? "Reading document…" : "Upload document"}</span>
            <input
              type="file"
              accept=".pdf,.docx,.pptx,.xlsx,.txt"
              aria-describedby="upload-formats"
              disabled={busy || !online}
              className="absolute inset-0 w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void uploadDocument(file);
              }}
            />
          </label>
          <span id="upload-formats" className="text-xs text-muted">PDF, Word, PowerPoint, Excel, or TXT · parsed in your browser</span>
          {upload && sourceSegments && (
            <span role="status" className="max-w-full break-words rounded-full border border-primary/60 px-2.5 py-0.5 text-xs text-primary">
              {upload.fileName} · {upload.format.toUpperCase()} · {sourceSegments.length} {sourceSegments.length === 1 ? "segment" : "segments"}
            </span>
          )}
        </div>
        {uploading && <p role="status" className="mt-2 text-sm text-muted">Reading document…</p>}
        {uploadError && <p role="alert" className="mt-2 text-sm text-accent">{uploadError}</p>}
        {upload?.warnings.map((warning) => <p key={warning} className="mt-2 text-sm text-muted">{warning}</p>)}
        {uploadCheckoutOpen && (
          <div className="mt-2 text-sm text-muted">
            <p role="status">Finish or cancel checkout in the new window. Keep this tab open to retain your source locations and draft history.</p>
            <button type="button" className="mt-1 text-primary underline" onClick={() => {
              checkoutCleanupRef.current?.();
              setUploadCheckoutOpen(false);
              setPhase("idle");
              setNotice("Checkout window closed. If you paid, check your Stripe receipt before starting another checkout.");
            }}>
              Return to editor
            </button>
          </div>
        )}
        <p role="status" className={online ? "sr-only" : "mt-2 text-sm text-accent"}>
          {!online && "You’re offline. Reconnect to run a paid audit. The free demo still works."}
        </p>
        <p role="status" className="sr-only">
          {phase === "paying" && "Opening checkout…"}
          {phase === "running" &&
            (isDemoResult ? "Replaying precomputed audit" : "Running audit")}
          {phase === "done" && "Audit report ready."}
        </p>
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
        {notice && <p role="status" className="mt-2 text-sm text-primary">{notice}</p>}
        {activeJobId && phase === "error" && (
          <button type="button" disabled={!online} onClick={() => void resumeBackgroundAudit(activeJobId)}
            className="mt-2 rounded border border-primary/60 px-3 py-1.5 text-sm font-semibold text-primary disabled:opacity-40">
            Reconnect to background audit
          </button>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
          <p className="text-xs text-muted">
            Zero-retention default: documents and reports stay in your browser and are not stored on our servers.
          </p>
          <button type="button" onClick={deleteMyData}
            className="rounded border border-border-subtle px-3 py-1.5 text-xs font-semibold hover:border-primary">
            Delete my data
          </button>
        </div>
        <p role="status" className={deletionNotice ? "mt-2 text-sm text-primary" : "sr-only"}>{deletionNotice}</p>
      </section>

      {/* ---------- Progress ---------- */}
      <AuditPassAnnouncement passStates={phase === "running" ? passStates : []} />
      {phase === "running" && (
        <section className="mt-6 rounded-lg border border-border-subtle bg-surface p-4">
          <h2 className="text-sm font-semibold">
            {resumedJob ? "Resumed background audit..." : activeJobId ? "Running background audit" : isDemoResult ? "Replaying precomputed audit" : "Running audit"}
          </h2>
          {retryingAudit && <p role="status" className="mt-2 text-sm text-accent">The first attempt failed. Retrying audit once before requesting a refund if needed.</p>}
          <AuditProgress passStates={passStates} />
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
        <section role="alert" className="mt-6 rounded-lg border border-accent/50 bg-surface p-4 text-sm">
          <h2 className="font-semibold text-accent">Something needs your attention</h2>
          <p className="mt-1 leading-relaxed">{error}</p>
          {!isEmpty && <p className="mt-2 text-muted">Your text is still in the editor.</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {(checkoutFailed || hasRetrySession || activeJobId) && (
              <button type="button" disabled={!canRetry} onClick={retry}
                className="min-h-[44px] rounded border border-primary/60 px-3 font-semibold text-primary hover:bg-primary/10 disabled:opacity-45">Retry</button>
            )}
            <button type="button" onClick={() => {
              setError(null);
              setCheckoutFailed(false);
              if (!activeJobId) setPhase("idle");
              jumpToEditor();
            }} className="min-h-[44px] rounded border border-border-subtle px-3 font-semibold text-muted hover:text-foreground">Dismiss</button>
          </div>
        </section>
      )}

      {/* ---------- Results ---------- */}
      {phase === "done" && report && (
        <>
          {isDemoResult && (
            <section className="mt-6 rounded-lg border border-accent/50 bg-surface p-4 text-sm">
              <span className="font-semibold text-accent">Precomputed demonstration.</span>{" "}
              This is the stored result of a real audit of the synthetic sample memo, replayed
              without calling the model. A paid audit runs the full pipeline live on your
              document.
            </section>
          )}
          <section className="mt-6 rounded-lg border border-primary/40 bg-surface p-4">
            <h2 className="text-sm font-semibold text-primary">Decision risk summary</h2>
            <p className="mt-2 text-sm leading-relaxed">{report.fragilitySummary}</p>
            {!reportSource && <p className="mt-2 text-sm text-muted">
              This tab resumed without the original document. Verified excerpts are available, but original source locations are not.
            </p>}
            <p className="mt-3 text-xs text-muted">
              {report.claims.length} claims · audit ran in {(report.elapsedMs / 1000).toFixed(1)}s
              {isDemoResult ? " (original run)" : ""} · citations verified{" "}
              {report.verifierStats.passed}/{report.verifierStats.checked} · Rubric v
              {report.rubricVersion}
            </p>
            <div role="group" aria-label="Export report" className="mt-4 flex flex-wrap gap-2">
              {([
                ["docx", "Export Word (.docx)"],
                ["pdf", "Export PDF"],
                ["csv", "Export CSV"],
                ["json", "Export JSON"],
              ] as const).map(([format, label]) => (
                <button key={format} type="button" onClick={() => void exportReport(format)}
                  aria-label={format === "json" ? "Export JSON — Download report (JSON)" : undefined}
                  disabled={Boolean(exporting)}
                  className="rounded border border-primary/60 px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-50">
                  {label}
                </button>
              ))}
            </div>
            {exporting && <p role="status" className="mt-2 text-sm text-muted">Preparing export…</p>}
            {exportError && <p role="alert" className="mt-2 text-sm text-accent">{exportError}</p>}
          </section>

          <section aria-label="Claim summary" className="z-20 mt-6 rounded-lg border border-border-subtle bg-surface px-3 py-2 shadow-md shadow-black/40 sm:sticky sm:top-2">
            <div className="flex flex-wrap items-center justify-between gap-x-4">
              <p className="text-sm font-semibold">{report.claims.length} total claims</p>
              <button type="button" onClick={() => setKeyboardDialog("palette")}
                className="min-h-[44px] rounded px-2 text-sm font-semibold text-primary hover:bg-primary/10">Jump to claim</button>
            </div>
            <div className="flex flex-wrap gap-1">
              {STATUS_ORDER.map((status) => (
                <button key={status} type="button" aria-pressed={filters.status === status}
                  onClick={() => setFilters((current) => ({ ...current, status: current.status === status ? "" : status }))}
                  className={`min-h-8 rounded-full border px-2 text-xs font-medium aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-current ${STATUS_STYLE[status]}`}>
                  {status === "Opinion (not scoreable)" ? "Opinion" : status} · {statusCounts.get(status) ?? 0}
                </button>
              ))}
            </div>
          </section>
          <section aria-label="Filter and sort claims" className="mt-4 rounded-lg border border-border-subtle bg-surface p-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <LedgerSelect label="Status" value={filters.status}
                onChange={(status) => setFilters((current) => ({ ...current, status: status as ClaimFilters["status"] }))}
                options={[["", "All"], ...STATUS_ORDER.map((status) => [status, status] as const)]} />
              <LedgerSelect label="Claim Type" value={filters.type}
                onChange={(type) => setFilters((current) => ({ ...current, type: type as ClaimFilters["type"] }))}
                options={[["", "All"], ...claimTypes.map((type) => [type, type] as const)]} />
              <LedgerSelect label="Decision Impact" value={filters.impact}
                onChange={(impact) => setFilters((current) => ({ ...current, impact: impact as ClaimFilters["impact"] }))}
                options={[["", "All"], ...Object.entries(IMPACT_LABELS)]} />
              <LedgerSelect label="Sort by" value={sortMode} onChange={(mode) => setSortMode(mode as SortMode)}
                options={Object.entries(SORT_LABELS)} />
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-sm text-muted">Showing {visibleClaims.length} of {report.claims.length} claims</p>
              {hasFilters && <button type="button" onClick={() => setFilters(DEFAULT_FILTERS)}
                className="min-h-8 rounded px-2 text-sm font-semibold text-primary underline underline-offset-4">Reset filters</button>}
            </div>
          </section>
          <section
            aria-label="Audit claims"
            tabIndex={0}
            className="mt-4 rounded-lg border border-border-subtle bg-surface"
          >
            <table className="w-full table-fixed text-left text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs uppercase tracking-wide text-muted">
                  <th scope="col" className="px-3 py-3 font-medium sm:px-4">Claim</th>
                  <th scope="col" className="hidden w-1/6 px-4 py-3 font-medium sm:table-cell">Type</th>
                  <th
                    scope="col"
                    aria-sort={sortMode === "impact-desc" ? "descending" : sortMode === "impact-asc" ? "ascending" : "none"}
                    className="hidden w-28 px-4 py-3 font-medium sm:table-cell"
                  >
                    <button type="button" onClick={cycleSort} className="uppercase tracking-wide hover:text-primary">
                      Impact {sortMode === "impact-desc" ? "↓" : sortMode === "impact-asc" ? "↑" : "⇅"}
                    </button>
                  </th>
                  <th scope="col" className="w-[36%] px-2 py-3 font-medium sm:w-40 sm:px-4">Status</th>
                </tr>
              </thead>
              <tbody>
                {visibleClaims.map((claim) => (
                  <ClaimRow
                    key={claim.id}
                    claim={claim}
                    expanded={expanded.has(claim.id)}
                    onToggle={() => toggleRow(claim.id)}
                    citationIndex={citationIndex}
                    onViewCitation={setCitationLocations}
                  />
                ))}
              </tbody>
            </table>
            {visibleClaims.length === 0 && (
              <div className="p-5 text-center text-sm">
                <p className="font-semibold">{hasFilters ? "No claims match these filters." : "There are no claims in this report."}</p>
                {hasFilters && <p className="mt-1 text-muted">Change a filter or reset filters to see more claims.</p>}
              </div>
            )}
          </section>
          <VerifiedSourceList sources={citationIndex.sources} onView={setCitationLocations} />
          <AssumptionMap claims={report.claims} document={reportSource?.text ?? ""} />
          <SpreadsheetLink document={reportSource?.text ?? ""} />
          <OutsideEvidence claims={report.claims} offline={!online} />
          <section aria-labelledby="draft-comparison" className="mt-6 rounded-lg border border-border-subtle bg-surface p-4">
            <h2 id="draft-comparison" className="text-sm font-semibold text-primary">What changed since the last draft?</h2>
            <p className="mt-2 text-sm text-muted">
              {importedReport ? "Comparing with the imported draft." : previousReport
                ? "Comparing with the last completed audit in this tab."
                : "Run another audit in this tab or choose an exported JSON report to compare."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="relative inline-flex rounded border border-border-subtle px-3 py-1.5 text-sm focus-within:outline-2 focus-within:outline-primary has-disabled:opacity-40">
                <span>Compare with previous draft (.json)</span>
                <input type="file" accept=".json,application/json" disabled={comparing}
                  className="absolute inset-0 w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void importPreviousReport(file);
                  }} />
              </label>
              {importedReport && <button type="button" disabled={comparing} className="px-2 py-1 text-sm text-primary underline"
                onClick={() => { setImportedReport(null); setComparisonError(null); }}>Clear imported draft</button>}
            </div>
            {comparing && <p role="status" className="mt-2 text-sm text-muted">Reading previous draft…</p>}
            {comparisonError && <p role="alert" className="mt-2 text-sm text-accent">{comparisonError}</p>}
            {diff && <DraftChanges diff={diff} />}
          </section>
        </>
      )}

      {rubricOpen && <RubricModal onClose={() => setRubricOpen(false)} />}
      {citationLocations && <SourceViewer locations={citationLocations} onClose={() => setCitationLocations(null)} />}
      {keyboardDialog === "palette" && <CommandPalette entries={paletteEntries}
        onClose={() => setKeyboardDialog((current) => current === "palette" ? null : current)} />}
      {keyboardDialog === "shortcuts" && <KeyboardShortcuts
        onClose={() => setKeyboardDialog((current) => current === "shortcuts" ? null : current)} />}

      {/* ---------- Footer ---------- */}
      <footer className="mt-12 space-y-1 border-t border-border-subtle pt-6 text-center text-xs text-muted">
        <p className="flex items-center justify-center gap-4">
          <Link href="/accuracy" className="inline-flex min-h-[44px] items-center text-primary underline underline-offset-4">Accuracy</Link>
          <button type="button" onClick={() => setKeyboardDialog("shortcuts")}
            className="keyboard-hint hidden min-h-[44px] rounded underline underline-offset-4 hover:text-primary md:inline">Keyboard shortcuts</button>
        </p>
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

function SampleFindings({ onRunDemo, busy }: { onRunDemo: () => void; busy: boolean }) {
  if (!DEMO_CONTRADICTION?.contradiction || !DEMO_ABSENCE) return null;
  const { passageA, passageB, explanation } = DEMO_CONTRADICTION.contradiction;
  const card = "flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-5";
  const quote = "border-l-2 border-accent/60 pl-3 text-sm leading-relaxed text-foreground/90";
  const badge = (status: DerivedStatus) =>
    <span className={`self-start rounded-lg border px-2 py-0.5 text-xs ${STATUS_STYLE[status]}`}>{status}</span>;
  return (
    <section aria-labelledby="sample-findings" className="mb-12">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="sample-findings" className="text-base font-semibold">What it found in the sample memo</h2>
        <span className="text-xs text-muted">Synthetic document, stored result</span>
      </div>
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <article className={card}>
          {badge(DEMO_CONTRADICTION.status)}
          <blockquote className={quote}>&ldquo;{passageA}&rdquo;</blockquote>
          <blockquote className={quote}>&ldquo;{passageB}&rdquo;</blockquote>
          <p className="text-sm leading-relaxed text-muted">{explanation}</p>
        </article>
        <article className={card}>
          {badge(DEMO_ABSENCE.status)}
          <blockquote className={quote}>&ldquo;{DEMO_ABSENCE.sourceSentence}&rdquo;</blockquote>
          <p className="text-sm leading-relaxed text-muted">{ABSENCE_STATEMENT}</p>
          <button type="button" onClick={onRunDemo} disabled={busy}
            className="mt-auto min-h-[44px] self-start text-sm font-semibold text-primary underline underline-offset-4 disabled:opacity-40">
            See all {DEMO_REPORT.claims.length} claims
          </button>
        </article>
      </div>
    </section>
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

function DraftChanges({ diff }: { diff: ReportDiff }) {
  const { summary, added, removed, changed, unchangedCount } = diff;
  return (
    <div className="mt-4 space-y-3 text-sm">
      <p role="status">
        {summary.added} added · {summary.removed} removed · {summary.statusChanged} status changed · {summary.changed} changed overall · {unchangedCount} unchanged
      </p>
      {!summary.added && !summary.removed && !summary.changed && <p className="text-muted">No claim changes found.</p>}
      {([
        ["Added claims", added],
        ["Removed claims", removed],
      ] as const).map(([title, claims]) => claims.length > 0 && (
        <div key={title}>
          <h3 className="font-semibold">{title}</h3>
          <ul className="ml-4 list-disc space-y-1">
            {claims.map((claim, index) => <li key={`${claim.id}-${index}`} className="break-words">{claim.text} — {claim.status}</li>)}
          </ul>
        </div>
      ))}
      {changed.length > 0 && (
        <div>
          <h3 className="font-semibold">Changed claims</h3>
          <ul className="mt-1 space-y-2">
            {changed.map(({ previous, current, previousStatus, currentStatus, previousScore, currentScore, evidenceChanged }, index) => (
              <li key={`${current.id}-${index}`} className="break-words rounded border border-border-subtle p-3">
                <p className="font-medium">{current.text}</p>
                {previous.text !== current.text && <p className="text-muted">Previous wording: {previous.text}</p>}
                {previous.type !== current.type && <p>Category: {previous.type} → {current.type}</p>}
                <p>Status: {previousStatus === currentStatus ? currentStatus : `${previousStatus} → ${currentStatus}`}</p>
                {evidenceChanged && <p>Verified evidence changed.</p>}
                {previousScore !== currentScore && (
                  <>
                    <p className="text-muted">Previous rubric score: {previousScore}</p>
                    <p className="text-muted">Current rubric score: {currentScore}</p>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AuditProgress({ passStates }: { passStates: PassState[] }) {
  const completed = passStates.filter((state) => state === "done").length;
  const searchComplete = passStates.slice(2, 5).filter((state) => state === "done").length;
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm font-semibold">{completed} of {PASS_LABELS.length} passes complete</p>
      <div role="progressbar" aria-label="Audit progress" aria-valuemin={0} aria-valuemax={PASS_LABELS.length} aria-valuenow={completed}
        className="h-2 overflow-hidden rounded-full bg-border-subtle">
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${completed / PASS_LABELS.length * 100}%` }} />
      </div>
      <div className="rounded border border-border-subtle bg-background p-2">
        <p className="text-sm font-semibold">Support search: {searchComplete} / 3 passes</p>
        <ol aria-label="Support search passes" className="mt-1 flex flex-wrap gap-2">
          {SUPPORT_SEARCH_LABELS.map((label, index) => {
            const state = passStates[index + 2];
            return (
              <li key={label} aria-current={state === "running" ? "step" : undefined}
                className={`rounded border px-2 py-1 text-xs ${state === "done" ? "border-ok/50 text-ok" : state === "running" ? "border-primary text-primary" : "border-border-subtle text-muted"}`}>
                <span aria-hidden="true">{state === "done" ? "✓ " : state === "running" ? "● " : ""}</span>
                Pass {index + 3}: {label}
                <span className="sr-only"> ({state === "done" ? "complete" : state === "running" ? "in progress" : "pending"})</span>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

function AuditPassAnnouncement({ passStates }: { passStates: PassState[] }) {
  const active = passStates.indexOf("running");
  const lastComplete = passStates.lastIndexOf("done");
  return (
    <p aria-live="polite" aria-atomic="true" className="sr-only">
      {lastComplete >= 0 ? `${PASS_LABELS[lastComplete]} complete. ` : ""}
      {active >= 0 ? `Pass ${active + 1} in progress: ${PASS_LABELS[active]}.` : ""}
    </p>
  );
}

function LedgerSelect({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="block min-w-0 text-xs font-medium text-muted">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)}
        className="mt-1 min-h-[44px] w-full rounded border border-border-subtle bg-background px-2 text-sm text-foreground">
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </label>
  );
}

function ClaimRow({
  claim,
  expanded,
  onToggle,
  citationIndex,
  onViewCitation,
}: {
  claim: LedgerClaim;
  expanded: boolean;
  onToggle: () => void;
  citationIndex: ReturnType<typeof buildCitationIndex>;
  onViewCitation: (locations: CitationLocation[]) => void;
}) {
  const detailsId = useId();
  return (
    <>
      <tr
        onClick={onToggle}
        className="cursor-pointer border-b border-border-subtle last:border-b-0 hover:bg-surface-raised"
      >
        <td className="px-3 py-3 align-top sm:px-4">
          <button
            id={claimToggleId(claim.id)}
            type="button"
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            onClick={(event) => {
              event.stopPropagation();
              onToggle();
            }}
            className="break-words text-left"
          >
            <span aria-hidden="true" className="mr-2 text-xs text-muted">{expanded ? "▾" : "▸"}</span>
            {claim.text}
          </button>
          <p className="mt-1 break-words text-xs text-muted sm:hidden">{claim.type} · {IMPACT_LABELS[claim.rubric.decisionImpact]} impact</p>
          <CitationMarkers citations={citationIndex.byClaim.get(claim.id) ?? []} onView={onViewCitation} />
        </td>
        <td className="hidden break-words px-4 py-3 align-top text-muted sm:table-cell">{claim.type}</td>
        <td className="hidden px-4 py-3 align-top capitalize sm:table-cell">{claim.rubric.decisionImpact}</td>
        <td className="px-2 py-3 align-top sm:px-4">
          <span
            className={`inline-block max-w-full break-words rounded-lg border px-2 py-0.5 text-xs ${STATUS_STYLE[claim.status]}`}
          >
            {claim.status}
          </span>
        </td>
      </tr>
      {expanded && (
        <tr id={detailsId} className="border-b border-border-subtle bg-background/60 last:border-b-0">
          <td colSpan={4} className="px-4 py-4 sm:px-6">
            <div className="grid gap-4 break-words text-sm md:grid-cols-2">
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
                  <CitationQuote citation={citationIndex.byText.get(claim.sourceSentence)} onView={onViewCitation}
                    className="mt-2 border-l-2 border-primary/60 pl-3 text-sm italic text-foreground/90" />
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
                          <CitationQuote citation={citationIndex.byText.get(p)} onView={onViewCitation}
                            className="border-l-2 border-ok/60 pl-3 text-sm italic text-foreground/90" />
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
                    <CitationQuote citation={citationIndex.byText.get(claim.contradiction.passageA)} onView={onViewCitation}
                      className="mt-2 border-l-2 border-accent/70 pl-3 text-sm italic" />
                    <CitationQuote citation={citationIndex.byText.get(claim.contradiction.passageB)} onView={onViewCitation}
                      className="mt-2 border-l-2 border-accent/70 pl-3 text-sm italic" />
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

function SourceViewer({ locations, onClose }: { locations: CitationLocation[]; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const highlightRef = useRef<HTMLElement>(null);
  const labelId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    const highlight = highlightRef.current;
    if (highlight) {
      dialog.scrollTop += highlight.getBoundingClientRect().top - dialog.getBoundingClientRect().top - dialog.clientHeight / 2;
    }
  }, []);
  return (
    <dialog ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={labelId} onClose={onClose}
      className="m-auto max-h-[85vh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-lg border border-border-subtle bg-surface text-foreground backdrop:bg-black/70">
      <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-border-subtle bg-surface px-6 py-4">
        <div>
          <h2 id={labelId} className="text-lg font-semibold">Source Viewer</h2>
          {locations.length === 1 && <h3 className="break-words text-sm font-semibold text-primary">{locations[0].segment.label}</h3>}
        </div>
        <button type="button" onClick={() => dialogRef.current?.close()}
          className="rounded border border-border-subtle px-3 py-1 text-sm hover:border-primary">Close</button>
      </div>
      <div className="space-y-4 p-6">
        {locations.map(({ segment, matchStart, matchEnd }, index) => (
          <section key={segment.id}>
            {locations.length > 1 && <h3 className="mb-2 break-words text-sm font-semibold text-primary">{segment.label}</h3>}
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
              {segment.text.slice(0, matchStart)}
              <mark ref={index === 0 ? highlightRef : undefined} className="rounded bg-[#f9d67a] text-background">{segment.text.slice(matchStart, matchEnd)}</mark>
              {segment.text.slice(matchEnd)}
            </p>
          </section>
        ))}
      </div>
    </dialog>
  );
}

function RubricField({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
      <dt className="text-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function RubricModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const labelId = useId();
  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={labelId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="m-auto max-h-[85vh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-lg border border-border-subtle bg-surface text-foreground backdrop:bg-black/70"
    >
      <div className="p-6">
        <div className="flex items-start justify-between">
          <h2 id={labelId} className="text-lg font-semibold">Rubric v1.0</h2>
          <button onClick={() => dialogRef.current?.close()} className="text-muted hover:text-foreground" aria-label="Close">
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
            detail="Whether verified passages elsewhere in the document establish the claim. A claim only earns the absence label after three independent searches find no qualifying evidence. For quantified claims, related passages that do not establish the number do not count."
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
            <span className="text-foreground">No support found</span> — no qualifying support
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
    </dialog>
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
