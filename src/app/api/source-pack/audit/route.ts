import { NextRequest } from "next/server";
import { verifyAndConsumePaidSession } from "@/lib/stripeServer";
import { SourcePackLimitError } from "@/lib/sourcePack/limits";
import { SourcePackParseError } from "@/lib/sourcePack/parser";
import {
  assertSourcePackPreflight,
  runSourcePackVerification,
  SourcePackPipelineError,
} from "@/lib/sourcePack/pipeline";
import {
  parseSourcePackRequest,
  SourcePackRequestError,
} from "@/lib/sourcePack/request";
import type { SourcePackEvent } from "@/lib/sourcePack/types";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return eventError(
      "The source-pack judge is not configured on this server. Do not purchase another verification.",
      503,
      true,
    );
  }
  if (!process.env.HF_TOKEN && !process.env.HUGGING_FACE_API_KEY) {
    return eventError(
      "The source retrieval service is not configured on this server. Do not purchase another verification.",
      503,
      true,
    );
  }

  let parsed: Awaited<ReturnType<typeof parseSourcePackRequest>>;
  try {
    parsed = await parseSourcePackRequest(request, { requireCheckoutSession: true });
    assertSourcePackPreflight(parsed.pack);
  } catch (error) {
    if (
      error instanceof SourcePackRequestError ||
      error instanceof SourcePackLimitError ||
      error instanceof SourcePackParseError ||
      error instanceof SourcePackPipelineError
    ) {
      return eventError(
        `${error.message} No verification was started and this payment was not consumed.`,
        400,
        true,
      );
    }
    console.error("[evidence-ledger] source-pack request validation failed.");
    return eventError(
      "This source pack could not be validated. No verification was started and this payment was not consumed.",
      400,
      true,
    );
  }

  let payment;
  try {
    payment = await verifyAndConsumePaidSession(
      parsed.checkoutSessionId as string,
      parsed.pack.packHash,
      "source-pack",
    );
  } catch {
    console.error("[evidence-ledger] unexpected source-pack payment verification failure.");
    return eventError(
      "We couldn't verify your payment right now. Retry with this existing payment; do not purchase another verification.",
      503,
      true,
    );
  }
  if (!payment.ok) {
    return eventError(payment.message, payment.status, payment.canRetryPayment);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: SourcePackEvent) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      try {
        send({
          type: "progress",
          stage: "validating",
          message: "Source-pack limits and payment binding verified.",
        });
        send({
          type: "progress",
          stage: "parsing",
          message: `Parsed ${parsed.pack.sources.length} transient source files into bounded chunks.`,
          completed: parsed.pack.sources.length,
          total: parsed.pack.sources.length,
        });
        const report = await runSourcePackVerification(parsed.pack, send);
        send({ type: "report", report });
      } catch (error) {
        const stage = error instanceof SourcePackPipelineError ? error.stage : "validating";
        console.error(
          `[evidence-ledger] source-pack failed type=${error instanceof Error ? error.name : "unknown"} stage=${stage}.`,
        );
        send({
          type: "error",
          retryable: false,
          message:
            "The source-pack verification stopped before a report was completed. Your payment was claimed; do not pay again. Keep your Stripe receipt and contact the site operator so the failed run can be resolved.",
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function eventError(message: string, status: number, retryable: boolean): Response {
  const event: SourcePackEvent = { type: "error", message, retryable };
  return new Response(`${JSON.stringify(event)}\n`, {
    status,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
