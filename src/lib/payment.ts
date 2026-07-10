// Pure payment helpers - no Stripe SDK imports, so these are unit-testable
// and safe to share. The Stripe API calls live in stripeServer.ts.

import { createHash } from "node:crypto";
import { CHECKOUT_VALIDITY_MINUTES } from "./config";

// SHA-256 hex of the raw document text. The client computes the same value
// with WebCrypto before checkout; the hash (never the document) rides on the
// Stripe session metadata and binds the payment to exactly one document.
export function documentHash(document: string): string {
  return createHash("sha256").update(document, "utf8").digest("hex");
}

export function isValidDocumentHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

// A paid Checkout session is only accepted within CHECKOUT_VALIDITY_MINUTES
// of its creation. Stripe reports `created` in epoch seconds.
export function isWithinCheckoutWindow(
  createdEpochSeconds: number,
  nowMs: number = Date.now(),
): boolean {
  const ageMs = nowMs - createdEpochSeconds * 1000;
  return ageMs >= 0 && ageMs <= CHECKOUT_VALIDITY_MINUTES * 60_000;
}

export type PaymentVerification =
  | { ok: true }
  | { ok: false; status: number; message: string };
