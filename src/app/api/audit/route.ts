import { NextRequest } from "next/server";
import { MAX_DOCUMENT_CHARS } from "@/lib/config";
import { documentHash } from "@/lib/payment";
import { assertAuditPreflight, PipelineError, runAudit } from "@/lib/pipeline";
import type { AuditEvent } from "@/lib/schemas";
import { verifyAndConsumePaidSession } from "@/lib/stripeServer";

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
export async function POST(request: NextRequest) {
  let document: string;
  let checkoutSessionId: unknown;
  try {
    const body: unknown = await request.json();
    if (
      typeof body !== "object" ||
      body === null ||
      typeof (body as { document?: unknown }).document !== "string"
    ) {
      return jsonError('Request body must be {"document": string, "checkoutSessionId": string}.', 400);
    }
    document = (body as { document: string }).document;
    checkoutSessionId = (body as { checkoutSessionId?: unknown }).checkoutSessionId;
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }

  if (document.trim().length === 0) {
    return jsonError("Document is empty.", 400);
  }
  if (document.length > MAX_DOCUMENT_CHARS) {
    return jsonError(
      `This document is ${document.length.toLocaleString()} characters; the limit is ${MAX_DOCUMENT_CHARS.toLocaleString()}. Please shorten it and try again.`,
      400,
    );
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return jsonError("The audit service isn't configured on this server yet.", 500);
  }

  try {
    assertAuditPreflight(document);
  } catch (error) {
    const message =
      error instanceof PipelineError
        ? `${error.message} No audit was started and this payment was not consumed.`
        : "This document could not be checked against the audit budget.";
    return jsonError(message, 400, false);
  }

  if (typeof checkoutSessionId !== "string" || checkoutSessionId.length === 0) {
    return jsonError(
      "Payment is required before an audit can run. Please complete checkout first.",
      402,
      false,
    );
  }
  try {
    const verification = await verifyAndConsumePaidSession(
      checkoutSessionId,
      documentHash(document),
    );
    if (!verification.ok) {
      return jsonError(
        verification.message,
        verification.status,
        verification.canRetryPayment,
      );
    }
  } catch {
    console.error("[evidence-ledger] unexpected payment verification failure.");
    return jsonError(
      "We couldn't verify your payment right now. Please try again; do not purchase a second audit.",
      503,
      true,
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AuditEvent) => {
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      try {
        const report = await runAudit(document, (p) =>
          send({ type: "pass", pass: p.pass, name: p.name, state: p.state }),
        );
        send({ type: "result", report });
      } catch (err) {
        const pass = err instanceof PipelineError ? err.pass : 0;
        const where = pass > 0 ? ` during pass ${pass}` : "";
        const message =
          `The audit stopped${where} before a report was completed. ` +
          "Your payment was recorded; please do not pay again. Keep your Stripe receipt and contact the site operator so the failed run can be resolved.";
        console.error(`[evidence-ledger] audit failed type=${err instanceof Error ? err.name : "unknown"} pass=${pass}.`);
        send({ type: "error", message, canRetryPayment: false });
      } finally {
        controller.close();
      }
    },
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
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
  });
}
