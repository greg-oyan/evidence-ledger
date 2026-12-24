import { randomUUID } from "node:crypto";
import type { AuditRequestFailure } from "./auditRequest";
import { BudgetExceededError, type AuditBudget, type ProgressCallback } from "./pipeline";
import type { AuditReport } from "./reportData";

export const JOB_TTL_MS = 30 * 60 * 1000;

export type AuditJob = {
  jobId: string;
  checkoutSessionId: string;
  docHash: string;
  paymentIntentId: string;
  status: "queued" | "running" | "retrying" | "completed" | "failed_refunded" | "failed_refund_error";
  attempt: 1 | 2;
  currentPass: number;
  currentPassName: string;
  report?: AuditReport;
  refundId?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export type PublicAuditJob = Omit<AuditJob, "checkoutSessionId" | "docHash" | "paymentIntentId">;
type JobInput = Pick<AuditJob, "checkoutSessionId" | "docHash" | "paymentIntentId">;
type JobSubmission = { ok: true; job: AuditJob; created: boolean } | AuditRequestFailure;
type VerifyPayment = () => Promise<{ ok: true; paymentIntentId: string } | AuditRequestFailure>;

export function makeAuditJob(input: JobInput): AuditJob {
  const now = Date.now();
  return {
    ...input, jobId: randomUUID(), status: "queued", attempt: 1, currentPass: 0, currentPassName: "",
    createdAt: now, updatedAt: now,
  };
}

function hashMismatch(): AuditRequestFailure {
  return { ok: false, status: 409, message: "This payment is bound to a different document.", canRetryPayment: true };
}

export class AuditJobStore {
  private readonly jobs = new Map<string, AuditJob>();
  private readonly sessionJobs = new Map<string, string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pending = new Map<string, { docHash: string; result: Promise<JobSubmission> }>();

  getJob(id: string): AuditJob | undefined {
    const job = this.jobs.get(id);
    if (job && Date.now() - job.createdAt >= JOB_TTL_MS) {
      this.deleteJob(id);
      return undefined;
    }
    return job;
  }

  findJobByCheckoutSession(checkoutSessionId: string, docHash?: string): AuditJob | undefined {
    const id = this.sessionJobs.get(checkoutSessionId);
    const job = id ? this.getJob(id) : undefined;
    return job && (docHash === undefined || job.docHash === docHash) ? job : undefined;
  }

  deleteJob(id: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    delete job.report;
    this.jobs.delete(id);
    this.sessionJobs.delete(job.checkoutSessionId);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  async submit(checkoutSessionId: string, docHash: string, verify: VerifyPayment): Promise<JobSubmission> {
    const existing = this.findJobByCheckoutSession(checkoutSessionId);
    if (existing) return existing.docHash === docHash ? { ok: true, job: existing, created: false } : hashMismatch();

    const pending = this.pending.get(checkoutSessionId);
    if (pending) {
      if (pending.docHash !== docHash) return hashMismatch();
      const result = await pending.result;
      return result.ok ? { ...result, created: false } : result;
    }

    const result = Promise.resolve().then(async (): Promise<JobSubmission> => {
      const payment = await verify();
      if (!payment.ok) return payment;
      const job = makeAuditJob({ checkoutSessionId, docHash, paymentIntentId: payment.paymentIntentId });
      this.jobs.set(job.jobId, job);
      this.sessionJobs.set(checkoutSessionId, job.jobId);
      const timer = setTimeout(() => this.deleteJob(job.jobId), JOB_TTL_MS);
      timer.unref();
      this.timers.set(job.jobId, timer);
      return { ok: true, job, created: true };
    });
    this.pending.set(checkoutSessionId, { docHash, result });
    try {
      return await result;
    } finally {
      this.pending.delete(checkoutSessionId);
    }
  }
}

const processJobs = globalThis as typeof globalThis & { evidenceLedgerAuditJobs?: AuditJobStore };
export const auditJobs = processJobs.evidenceLedgerAuditJobs ??= new AuditJobStore();
export const findJobByCheckoutSession = (checkoutSessionId: string, docHash?: string) =>
  auditJobs.findJobByCheckoutSession(checkoutSessionId, docHash);

export function publicAuditJob(job: AuditJob): PublicAuditJob {
  const { jobId, status, attempt, currentPass, currentPassName, report, refundId, error, createdAt, updatedAt } = job;
  return { jobId, status, attempt, currentPass, currentPassName, report, refundId, error, createdAt, updatedAt };
}

type JobDependencies = {
  runAudit: (document: string, onProgress: ProgressCallback, budget: AuditBudget) => Promise<AuditReport>;
  refundPaymentIntent: (paymentIntentId: string, checkoutSessionId: string) =>
    Promise<{ refunded: boolean; refundId?: string; error?: string }>;
  onProgress?: ProgressCallback;
  onRetry?: () => void;
  keepReport?: () => boolean;
};

export async function runJobWithRetryAndRefund(job: AuditJob, document: string, deps: JobDependencies): Promise<void> {
  if (job.status !== "queued") return;
  const touch = () => { job.updatedAt = Date.now(); };
  const budget = { tokensUsed: 0 };
  let budgetExceeded = false;
  job.status = "running";
  touch();
  for (const attempt of [1, 2] as const) {
    if (attempt === 2) {
      job.status = "retrying";
      job.attempt = 2;
      job.currentPass = 0;
      job.currentPassName = "";
      touch();
      deps.onRetry?.();
    }
    let report: AuditReport;
    try {
      report = await deps.runAudit(document, (event) => {
        job.currentPass = event.pass;
        job.currentPassName = event.name;
        touch();
        deps.onProgress?.(event);
      }, budget);
    } catch (error) {
      if (error instanceof BudgetExceededError) {
        budgetExceeded = true;
        break;
      }
      continue;
    }
    if (!deps.keepReport || deps.keepReport()) job.report = report;
    job.status = "completed";
    touch();
    return;
  }
  const failure = budgetExceeded ? "The audit reached its token budget." : "The audit failed twice.";
  try {
    const refund = await deps.refundPaymentIntent(job.paymentIntentId, job.checkoutSessionId);
    if (refund.refunded) {
      job.status = "failed_refunded";
      job.refundId = refund.refundId;
      job.error = `${failure} Stripe accepted an automatic refund; it may take time to appear on your statement.`;
      touch();
      return;
    }
  } catch {
    // Stripe failures must not prevent a terminal job state.
  }
  job.status = "failed_refund_error";
  job.error = `${failure} We could not confirm an automatic refund. Do not pay again. Keep your Stripe receipt and contact the site operator.`;
  touch();
}
