import { readPaidAuditRequest } from "../../../lib/auditRequest";
import { auditJobs, publicAuditJob, runJobWithRetryAndRefund } from "../../../lib/jobs";
import { documentHash } from "../../../lib/payment";
import { runAudit } from "../../../lib/pipeline";
import { refundPaymentIntent, verifyAndConsumePaidSession } from "../../../lib/stripeServer";

export const runtime = "nodejs";
export const maxDuration = 300;

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  if (process.env.EVIDENCE_LEDGER_BACKGROUND_JOBS !== "1" || process.env.VERCEL === "1") {
    return Response.json({ backgroundUnavailable: true }, { status: 503, headers });
  }
  const result = await readPaidAuditRequest(request);
  if (!result.ok) {
    const { message, canRetryPayment, status } = result;
    return Response.json({ message, canRetryPayment }, { status, headers });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json({ message: "The audit service isn't configured on this server yet.", canRetryPayment: true }, { status: 503, headers });
  }
  const { document, checkoutSessionId } = result.input;
  const docHash = documentHash(document);
  try {
    const submitted = await auditJobs.submit(checkoutSessionId, docHash, () => verifyAndConsumePaidSession(checkoutSessionId, docHash));
    if (!submitted.ok) {
      const { message, canRetryPayment, status } = submitted;
      return Response.json({ message, canRetryPayment }, { status, headers });
    }
    const { job, created } = submitted;
    if (created) {
      queueMicrotask(() => {
        void runJobWithRetryAndRefund(job, document, {
          runAudit: (text, progress, budget) => runAudit(text, progress, undefined, budget),
          refundPaymentIntent,
          keepReport: () => auditJobs.getJob(job.jobId) === job,
        }).catch(() => console.error("[evidence-ledger] unexpected background audit failure."));
      });
    }
    return Response.json(publicAuditJob(job), { status: created ? 202 : 200, headers });
  } catch {
    console.error("[evidence-ledger] unexpected background payment verification failure.");
    return Response.json({
      message: "We couldn't verify your payment right now. Please try again; do not purchase a second audit.",
      canRetryPayment: true,
    }, { status: 503, headers });
  }
}
