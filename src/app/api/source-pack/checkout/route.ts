import { NextRequest } from "next/server";
import { createAuditCheckoutSession } from "@/lib/stripeServer";
import { SourcePackLimitError } from "@/lib/sourcePack/limits";
import { SourcePackParseError } from "@/lib/sourcePack/parser";
import {
  assertSourcePackPreflight,
  SourcePackPipelineError,
} from "@/lib/sourcePack/pipeline";
import {
  parseSourcePackRequest,
  SourcePackRequestError,
} from "@/lib/sourcePack/request";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  if (!process.env.STRIPE_SECRET_KEY) {
    return json({ message: "Payments aren't configured on this server yet." }, 500);
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return json({ message: "Source-pack verification isn't configured on this server yet." }, 500);
  }
  if (!process.env.HF_TOKEN && !process.env.HUGGING_FACE_API_KEY) {
    return json({ message: "Source retrieval isn't configured on this server yet." }, 500);
  }

  let parsed: Awaited<ReturnType<typeof parseSourcePackRequest>>;
  try {
    parsed = await parseSourcePackRequest(request);
  } catch (error) {
    if (
      error instanceof SourcePackRequestError ||
      error instanceof SourcePackLimitError ||
      error instanceof SourcePackParseError
    ) {
      return json({ message: error.message }, 400);
    }
    console.error("[evidence-ledger] source-pack checkout preflight failed.");
    return json({ message: "We couldn't validate this source pack." }, 400);
  }

  try {
    assertSourcePackPreflight(parsed.pack);
  } catch (error) {
    if (error instanceof SourcePackPipelineError) {
      return json({ message: error.message }, 400);
    }
    return json({ message: "This packet could not be checked against the token budget." }, 400);
  }

  try {
    const url = await createAuditCheckoutSession(
      parsed.pack.packHash,
      request.nextUrl.origin,
      "source-pack",
    );
    return json(
      {
        url,
        packHash: parsed.pack.packHash,
        manifest: parsed.pack.sources.map((source) => ({
          filename: source.filename,
          bytes: source.byteLength,
          pages: source.pageCount,
        })),
      },
      200,
    );
  } catch {
    console.error("[evidence-ledger] source-pack checkout session creation failed.");
    return json({ message: "We couldn't start checkout. Please try again in a moment." }, 502);
  }
}

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}
