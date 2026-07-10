// Pure payment helpers - no Stripe SDK imports, so these are unit-testable
// and safe to share. The Stripe API calls live in stripeServer.ts.

import { createHash } from "node:crypto";
import { CHECKOUT_VALIDITY_MINUTES } from "./config";

export type PaymentWorkflow = "internal" | "source-pack";

// SHA-256 hex of the raw document text. The client computes the same value
// with WebCrypto before checkout; the hash (never the document) rides on the
// Stripe session metadata and binds the payment to exactly one document.
export function documentHash(document: string): string {
  return createHash("sha256").update(document, "utf8").digest("hex");
}

export function isValidDocumentHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export function isPaymentWorkflowCompatible(
  storedWorkflow: string | undefined,
  expectedWorkflow: PaymentWorkflow,
): boolean {
  // Sessions created before M3 had no workflow marker and were internal
  // consistency audits. Source-pack payments always require an explicit tag.
  return (storedWorkflow ?? "internal") === expectedWorkflow;
}

// A paid Checkout session is only accepted shortly after its PaymentIntent
// was created. Stripe creates a payment-mode Checkout PaymentIntent when the
// session is confirmed, so this measures from payment confirmation rather
// than from the potentially much earlier Checkout-session creation time.
export function isWithinPaymentWindow(
  paymentCreatedEpochSeconds: number,
  validityMinutes: number = CHECKOUT_VALIDITY_MINUTES,
  nowMs: number = Date.now(),
): boolean {
  const ageMs = nowMs - paymentCreatedEpochSeconds * 1000;
  return ageMs >= 0 && ageMs <= validityMinutes * 60_000;
}

export type PaymentVerification =
  | { ok: true }
  | {
      ok: false;
      status: number;
      message: string;
      canRetryPayment: boolean;
    };

// Everything the verification decision needs, extracted from the Stripe
// session so the decision itself is a pure function (unit-tested across all
// rejection branches; stripeServer.ts supplies the live facts).
export interface SessionFacts {
  paymentStatus: string;
  amountTotal: number | null;
  currency: string | null;
  paymentCreatedEpochSeconds: number;
  docHashInMetadata: string | undefined;
  consumedAt: string | undefined;
  expectedAmountCents: number;
  validityMinutes: number;
}

export function evaluatePaidSession(
  facts: SessionFacts,
  expectedDocHash: string,
  nowMs: number = Date.now(),
): PaymentVerification {
  if (facts.paymentStatus !== "paid") {
    return {
      ok: false,
      status: 402,
      message: "This payment hasn't completed. Please finish checkout, then try again.",
      canRetryPayment: true,
    };
  }
  if (facts.amountTotal !== facts.expectedAmountCents || facts.currency !== "usd") {
    return {
      ok: false,
      status: 402,
      message: "This payment doesn't match the audit price.",
      canRetryPayment: false,
    };
  }
  if (!isWithinPaymentWindow(facts.paymentCreatedEpochSeconds, facts.validityMinutes, nowMs)) {
    return {
      ok: false,
      status: 402,
      message: `This payment session has expired (audits must start within ${facts.validityMinutes} minutes of payment). Please contact us for a refund or a fresh session.`,
      canRetryPayment: false,
    };
  }
  if (facts.docHashInMetadata !== expectedDocHash) {
    return {
      ok: false,
      status: 402,
      message:
        "This payment was made for different audit input. Use exactly the memo and source files from checkout, or purchase a new audit.",
      canRetryPayment: true,
    };
  }
  if (facts.consumedAt) {
    return {
      ok: false,
      status: 402,
      message:
        "This payment was already used for an audit. Each $10 payment covers one audit run.",
      canRetryPayment: false,
    };
  }
  return { ok: true };
}
