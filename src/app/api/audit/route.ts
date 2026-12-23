import { readPaidAuditRequest } from "../../../lib/auditRequest";
import { makeAuditJob, runJobWithRetryAndRefund } from "../../../lib/jobs";
import { documentHash } from "../../../lib/payment";
import { runAudit } from "../../../lib/pipeline";
import type { AuditEvent } from "../../../lib/schemas";
import { refundPaymentIntent, verifyAndConsumePaidSession } from "../../../lib/stripeServer";

export const runtime = "nodejs";
// A full seven-pass audit can take up to two minutes; give the function room.
export const maxDuration = 300;

// Streams newline-delimited JSON AuditEvents: pass start/done markers as the
// pipeline advances, then a single result (or error) event. Stateless - the
// document and the ledger exist only inside this request.
//
// Payment gate: every audit requires a paid, recent, unconsumed Stripe
// Checkout session bound to this exact document's hash. The free demo never
// calls this endpoint (it replays a bundled fixture client-side).
export async function POST(request: Request) {
  const result = await readPaidAuditRequest(request);
  if (!result.ok) return jsonError(result.message, result.status, result.canRetryPayment);
  if (!process.env.ANTHROPIC_API_KEY) {
    return jsonError("The audit service isn't configured on this server yet.", 500);
  }
  const { document, checkoutSessionId } = result.input;
  const docHash = documentHash(document);
  let paymentIntentId: string;
  try {
    const verification = await verifyAndConsumePaidSession(checkoutSessionId, docHash);
    if (!verification.ok) {
      return jsonError(
        verification.message,
        verification.status,
        verification.canRetryPayment,
      );
    }
    paymentIntentId = verification.paymentIntentId;
  } catch {
    console.error("[evidence-ledger] unexpected payment verification failure.");
    return jsonError(
      "We couldn't verify your payment right now. Please try again; do not purchase a second audit.",
      503,
      true,
    );
  }

  const job = makeAuditJob({ checkoutSessionId, docHash, paymentIntentId });
  const encoder = new TextEncoder();
  let disconnected = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AuditEvent) => {
        if (!disconnected) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      try {
        await runJobWithRetryAndRefund(job, document, {
          runAudit: (text, progress, budget) => runAudit(text, progress, undefined, budget),
          refundPaymentIntent,
          onProgress: (event) => send({ type: "pass", ...event }),
          onRetry: () => send({ type: "retry" }),
          keepReport: () => !disconnected,
        });
        if (job.report) send({ type: "result", report: job.report });
        else if (job.error) send({ type: "error", message: job.error, canRetryPayment: false });
      } finally {
        if (!disconnected) controller.close();
      }
    },
    cancel() { disconnected = true; },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function jsonError(message: string, status: number, canRetryPayment?: boolean): Response {
  const event: AuditEvent = { type: "error", message, canRetryPayment };
  return new Response(JSON.stringify(event) + "\n", {
    status,
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
