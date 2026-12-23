import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as postAudit } from "../../app/api/audit/route";
import { GET, DELETE } from "../../app/api/jobs/[id]/route";
import { POST as postJob } from "../../app/api/jobs/route";
import fixture from "../fixtures/sample-audit.json";
import { AuditJobStore, JOB_TTL_MS, makeAuditJob, publicAuditJob, runJobWithRetryAndRefund } from "../jobs";
import { documentHash } from "../payment";
import { BudgetExceededError } from "../pipeline";
import type { LedgerReport } from "../schemas";
import { refundPaymentIntent, verifyAndConsumePaidSession } from "../stripeServer";

const mocks = vi.hoisted(() => ({
  runAudit: vi.fn(),
  retrieve: vi.fn(),
  consume: vi.fn(),
  refund: vi.fn(),
}));

vi.mock("../pipeline", async (importOriginal) => ({
  ...await importOriginal<typeof import("../pipeline")>(),
  assertAuditPreflight: vi.fn(),
  runAudit: mocks.runAudit,
}));

vi.mock("stripe", () => ({
  default: class {
    static errors = { StripeError: Error, StripeInvalidRequestError: class extends Error {}, StripeIdempotencyError: class extends Error {} };
    checkout = { sessions: { retrieve: mocks.retrieve } };
    paymentIntents = { update: mocks.consume };
    refunds = { create: mocks.refund };
  },
}));

const report = fixture as LedgerReport;
const document = "Synthetic test document.";
const checkoutSessionId = "cs_test_example";
const docHash = documentHash(document);
const paymentIntentId = "pi_test_example";
const makeJob = () => makeAuditJob({ checkoutSessionId, docHash, paymentIntentId });
const jobRequest = () => new Request("http://example.test/api/jobs", {
  method: "POST", body: JSON.stringify({ document, checkoutSessionId }),
});

function mockPayment() {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_mock");
  vi.stubEnv("ANTHROPIC_API_KEY", "mock");
  const created = Math.floor(Date.now() / 1000);
  mocks.retrieve.mockResolvedValue({
    created, payment_status: "paid", amount_total: 1000, currency: "usd",
    metadata: { el_doc_hash: docHash }, payment_intent: { id: paymentIntentId, created, metadata: {} },
  });
  mocks.consume.mockImplementation(async (_id, data) => data);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("audit job store", () => {
  it("joins concurrent and later replays without consuming another payment, and rejects hash mismatches", async () => {
    const store = new AuditJobStore();
    const verify = vi.fn(async () => ({ ok: true as const, paymentIntentId }));
    const first = store.submit(checkoutSessionId, docHash, verify);
    const replay = store.submit(checkoutSessionId, docHash, verify);
    const mismatch = store.submit(checkoutSessionId, "different", verify);
    const created = await first;
    expect(created).toMatchObject({ ok: true, created: true });
    if (!created.ok) throw new Error("Expected a job");
    expect(await replay).toEqual({ ok: true, created: false, job: created.job });
    expect(await mismatch).toMatchObject({ ok: false, status: 409 });
    expect(await store.submit(checkoutSessionId, docHash, verify)).toEqual({ ok: true, created: false, job: created.job });
    expect(store.findJobByCheckoutSession(checkoutSessionId, docHash)).toBe(created.job);
    expect(store.findJobByCheckoutSession(checkoutSessionId, "different")).toBeUndefined();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(publicAuditJob(created.job)).not.toHaveProperty("paymentIntentId");
    expect(publicAuditJob(created.job)).not.toHaveProperty("docHash");
    expect(publicAuditJob(created.job)).not.toHaveProperty("checkoutSessionId");
    store.deleteJob(created.job.jobId);
  });

  it("does not reserve a job for a rejected payment", async () => {
    const store = new AuditJobStore();
    const result = await store.submit(checkoutSessionId, docHash, async () =>
      ({ ok: false, status: 402, message: "Payment required" }));
    expect(result).toMatchObject({ ok: false, status: 402 });
    expect(store.findJobByCheckoutSession(checkoutSessionId)).toBeUndefined();
  });

  it("expires jobs on a timer (without a read) and immediately purges deleted reports", async () => {
    vi.useFakeTimers();
    const store = new AuditJobStore();
    const verify = async () => ({ ok: true as const, paymentIntentId });
    const expired = await store.submit("expired", docHash, verify);
    const deleted = await store.submit("deleted", docHash, verify);
    if (!expired.ok || !deleted.ok) throw new Error("Expected jobs");
    expired.job.report = report;
    deleted.job.report = report;
    store.deleteJob(deleted.job.jobId);
    expect(store.getJob(deleted.job.jobId)).toBeUndefined();
    expect(deleted.job.report).toBeUndefined();
    await vi.advanceTimersByTimeAsync(JOB_TTL_MS);
    expect(expired.job.report).toBeUndefined();
    expect(store.getJob(expired.job.jobId)).toBeUndefined();
    expect(store.findJobByCheckoutSession("expired")).toBeUndefined();
  });
});

describe("runJobWithRetryAndRefund", () => {
  it("retries once, resets progress, and completes without a refund", async () => {
    const job = makeJob();
    const refund = vi.fn();
    const run = vi.fn()
      .mockImplementationOnce(async (_text, _progress, budget) => {
        budget.tokensUsed = 42;
        throw new Error("first attempt");
      })
      .mockImplementationOnce(async (_text, progress, budget) => {
        expect(job).toMatchObject({ status: "retrying", attempt: 2, currentPass: 0 });
        expect(budget.tokensUsed).toBe(42);
        progress({ pass: 3, name: "Search", state: "start" });
        return report;
      });
    await runJobWithRetryAndRefund(job, document, { runAudit: run, refundPaymentIntent: refund });
    expect(job).toMatchObject({ status: "completed", attempt: 2, currentPass: 3, report });
    await runJobWithRetryAndRefund(job, document, { runAudit: run, refundPaymentIntent: refund });
    expect(run).toHaveBeenCalledTimes(2);
    expect(refund).not.toHaveBeenCalled();
  });

  it("refunds immediately after budget exhaustion without starting attempt two", async () => {
    const job = makeJob();
    const run = vi.fn().mockRejectedValue(new BudgetExceededError("Budget reached", 2));
    const refund = vi.fn().mockResolvedValue({ refunded: true, refundId: "re_test" });
    const onRetry = vi.fn();
    await runJobWithRetryAndRefund(job, document, { runAudit: run, refundPaymentIntent: refund, onRetry });
    expect(run).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
    expect(refund).toHaveBeenCalledExactlyOnceWith(paymentIntentId, checkoutSessionId);
    expect(job).toMatchObject({ status: "failed_refunded", attempt: 1, refundId: "re_test", error: expect.stringContaining("token budget") });
  });

  it("refunds the verified intent exactly once after two failures", async () => {
    const job = makeJob();
    const run = vi.fn().mockRejectedValue(new Error("audit failed"));
    const refund = vi.fn().mockResolvedValue({ refunded: true, refundId: "re_test" });
    await runJobWithRetryAndRefund(job, document, { runAudit: run, refundPaymentIntent: refund });
    expect(run).toHaveBeenCalledTimes(2);
    expect(refund).toHaveBeenCalledExactlyOnceWith(paymentIntentId, checkoutSessionId);
    expect(job).toMatchObject({ status: "failed_refunded", attempt: 2, refundId: "re_test" });
  });

  it.each([false, true])("records a safe refund error when Stripe fails (throws: %s)", async (throws) => {
    const job = makeJob();
    const run = vi.fn().mockRejectedValue(new Error("private document detail"));
    const refund = throws ? vi.fn().mockRejectedValue(new Error("provider detail")) : vi.fn().mockResolvedValue({ refunded: false, error: "provider detail" });
    await runJobWithRetryAndRefund(job, document, { runAudit: run, refundPaymentIntent: refund });
    expect(job.status).toBe("failed_refund_error");
    expect(job.error).toContain("Do not pay again");
    expect(job.error).not.toContain("detail");
    expect(job.refundId).toBeUndefined();
  });
});

describe("paid audit routes with mocked Stripe", () => {
  it("returns the verified intent and sends the prescribed idempotent refund request", async () => {
    mockPayment();
    expect(await verifyAndConsumePaidSession(checkoutSessionId, docHash)).toEqual({ ok: true, paymentIntentId });
    mocks.refund.mockResolvedValue({ id: "re_test", status: "pending" });
    expect(await refundPaymentIntent(paymentIntentId, checkoutSessionId)).toEqual({ refunded: true, refundId: "re_test" });
    expect(mocks.refund).toHaveBeenCalledExactlyOnceWith({
      payment_intent: paymentIntentId,
      reason: "requested_by_customer",
      metadata: { el_reason: "audit_failed_after_retry", el_checkout_session_id: checkoutSessionId },
    }, { idempotencyKey: `evidence-ledger-refund-${paymentIntentId}` });
  });

  it("streams retry then refund without asking for another payment", async () => {
    mockPayment();
    mocks.runAudit.mockRejectedValue(new Error("provider detail"));
    mocks.refund.mockResolvedValue({ id: "re_test", status: "succeeded" });
    const stream = await postAudit(jobRequest());
    const events = (await stream.text()).trim().split("\n").map((line) => JSON.parse(line));
    expect(events).toEqual([
      { type: "retry" }, { type: "error", canRetryPayment: false, message: expect.stringContaining("Stripe accepted an automatic refund") },
    ]);
    expect(mocks.runAudit).toHaveBeenCalledTimes(2);
    expect(mocks.refund).toHaveBeenCalledTimes(1);
  });

  it("streams a budget refund as a terminal error with no retry event", async () => {
    mockPayment();
    mocks.runAudit.mockRejectedValue(new BudgetExceededError("Budget reached", 2));
    mocks.refund.mockResolvedValue({ id: "re_test", status: "succeeded" });
    const stream = await postAudit(jobRequest());
    expect(JSON.parse(await stream.text())).toEqual({
      type: "error", canRetryPayment: false, message: expect.stringContaining("token budget"),
    });
    expect(mocks.runAudit).toHaveBeenCalledTimes(1);
    expect(mocks.refund).toHaveBeenCalledTimes(1);
  });

  it("accepts and runs a detached job, replays its ID, returns no-store status and supports purge", async () => {
    mockPayment();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("EVIDENCE_LEDGER_BACKGROUND_JOBS", "1");
    let finish!: (result: LedgerReport) => void;
    mocks.runAudit.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const started = await postJob(jobRequest());
    expect(started.status).toBe(202);
    const { jobId } = await started.json();
    const args = { params: Promise.resolve({ id: jobId }) };
    const replay = await postJob(jobRequest());
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ jobId, status: "running" });
    expect(mocks.consume).toHaveBeenCalledTimes(1);
    expect(mocks.runAudit).toHaveBeenCalledTimes(1);
    finish(report);
    const status = await GET(jobRequest(), args);
    expect(status.headers.get("Cache-Control")).toBe("no-store");
    expect(await status.json()).toMatchObject({ status: "completed", report });
    expect((await DELETE(jobRequest(), args)).status).toBe(204);
    expect((await GET(jobRequest(), args)).status).toBe(404);
  });

  it("falls back before consuming payment when background jobs are off or on Vercel", async () => {
    vi.stubEnv("EVIDENCE_LEDGER_BACKGROUND_JOBS", "");
    expect(await (await postJob(jobRequest())).json()).toEqual({ backgroundUnavailable: true });
    vi.stubEnv("EVIDENCE_LEDGER_BACKGROUND_JOBS", "1");
    vi.stubEnv("VERCEL", "1");
    expect(await (await postJob(jobRequest())).json()).toEqual({ backgroundUnavailable: true });
    expect(mocks.retrieve).not.toHaveBeenCalled();
  });
});
