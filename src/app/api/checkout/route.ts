import { NextRequest } from "next/server";
import { estimateAuditInputTokens } from "@/lib/budget";
import { AUDIT_TOKEN_BUDGET, MAX_DOCUMENT_CHARS } from "@/lib/config";
import { isValidDocumentHash } from "@/lib/payment";
import { createAuditCheckoutSession } from "@/lib/stripeServer";

export const runtime = "nodejs";

// Creates a Stripe Checkout session for one paid audit. The client sends a
// SHA-256 of the document (never the document); the hash binds the payment
// to that exact document.
export async function POST(request: NextRequest) {
  let docHash: unknown;
  let docChars: unknown;
  try {
    const body = (await request.json()) as { docHash?: unknown; docChars?: unknown };
    docHash = body.docHash;
    docChars = body.docChars;
  } catch {
    return json({ message: "Request body must be valid JSON." }, 400);
  }

  if (!isValidDocumentHash(docHash)) {
    return json({ message: "Missing or malformed document hash." }, 400);
  }
  if (
    typeof docChars !== "number" ||
    !Number.isInteger(docChars) ||
    docChars <= 0 ||
    docChars > MAX_DOCUMENT_CHARS
  ) {
    return json(
      {
        message: `Documents must be between 1 and ${MAX_DOCUMENT_CHARS.toLocaleString()} characters.`,
      },
      400,
    );
  }
  if (!process.env.STRIPE_SECRET_KEY) {
    return json({ message: "Payments aren't configured on this server yet." }, 500);
  }
  const estimatedInputTokens = estimateAuditInputTokens(docChars);
  if (estimatedInputTokens > AUDIT_TOKEN_BUDGET) {
    return json(
      {
        message: `This document is too large to audit within the ${AUDIT_TOKEN_BUDGET.toLocaleString()}-token budget. Please shorten it before checkout.`,
      },
      400,
    );
  }

  try {
    const origin = request.nextUrl.origin;
    const url = await createAuditCheckoutSession(docHash, origin);
    return json({ url }, 200);
  } catch {
    console.error("[evidence-ledger] checkout session creation failed.");
    return json(
      { message: "We couldn't start checkout. Please try again in a moment." },
      502,
    );
  }
}

function json(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
