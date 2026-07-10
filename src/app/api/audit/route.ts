import { NextRequest } from "next/server";
import { MAX_DOCUMENT_CHARS } from "@/lib/config";
import { documentHash } from "@/lib/payment";
import { PipelineError, runAudit } from "@/lib/pipeline";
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
// ALLOW_UNPAID_AUDITS=1 bypasses the gate for local development only; it is
// never set in Vercel.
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

  if (process.env.ALLOW_UNPAID_AUDITS !== "1") {
    if (typeof checkoutSessionId !== "string" || checkoutSessionId.length === 0) {
      return jsonError(
        "Payment is required before an audit can run. Please complete checkout first.",
        402,
      );
    }
    const verification = await verifyAndConsumePaidSession(
      checkoutSessionId,
      documentHash(document),
    );
    if (!verification.ok) {
      return jsonError(verification.message, verification.status);
    }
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
        const message =
          err instanceof PipelineError
            ? err.pass > 0
              ? `The audit stopped during pass ${err.pass}. ${err.message}`
              : err.message
            : "Something went wrong while running the audit. You were charged for this run - please contact us and we'll make it right.";
        console.error(
          `[evidence-ledger] audit failed: ${err instanceof Error ? err.message : err}`,
        );
        send({ type: "error", message });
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

function jsonError(message: string, status: number): Response {
  const event: AuditEvent = { type: "error", message };
  return new Response(JSON.stringify(event) + "\n", {
    status,
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
  });
}
