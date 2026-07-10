import { NextRequest } from "next/server";
import { MAX_DOCUMENT_CHARS } from "@/lib/config";
import { PipelineError, runAudit } from "@/lib/pipeline";
import type { AuditEvent } from "@/lib/schemas";

export const runtime = "nodejs";
// A full seven-pass audit can take up to two minutes; give the function room.
export const maxDuration = 300;

// Streams newline-delimited JSON AuditEvents: pass start/done markers as the
// pipeline advances, then a single result (or error) event. Stateless - the
// document and the ledger exist only inside this request.
export async function POST(request: NextRequest) {
  let document: string;
  try {
    const body: unknown = await request.json();
    if (
      typeof body !== "object" ||
      body === null ||
      typeof (body as { document?: unknown }).document !== "string"
    ) {
      return jsonError('Request body must be {"document": string}.', 400);
    }
    document = (body as { document: string }).document;
  } catch {
    return jsonError("Request body must be valid JSON.", 400);
  }

  if (document.trim().length === 0) {
    return jsonError("Document is empty.", 400);
  }
  if (document.length > MAX_DOCUMENT_CHARS) {
    return jsonError(
      `Document exceeds the ${MAX_DOCUMENT_CHARS.toLocaleString()}-character limit.`,
      400,
    );
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return jsonError("Server is missing ANTHROPIC_API_KEY.", 500);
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
            ? `Audit failed at pass ${err.pass}: ${err.message}`
            : `Audit failed: ${err instanceof Error ? err.message : String(err)}`;
        console.error(`[evidence-ledger] ${message}`);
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
