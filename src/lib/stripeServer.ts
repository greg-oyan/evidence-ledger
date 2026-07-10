// Server-only Stripe integration. The client never talks to Stripe directly:
// it receives a hosted Checkout URL from /api/checkout and later presents the
// session id to /api/audit, which verifies everything server-side.

import Stripe from "stripe";
import { randomUUID } from "node:crypto";
import {
  CHECKOUT_VALIDITY_MINUTES,
  PRICE_USD_CENTS,
  PRODUCT_NAME,
  SOURCE_PACK_PRODUCT_NAME,
} from "./config";
import {
  evaluatePaidSession,
  isPaymentWorkflowCompatible,
  type PaymentVerification,
  type PaymentWorkflow,
} from "./payment";

const paymentServiceUnavailable = (): PaymentVerification => ({
  ok: false,
  status: 503,
  message:
    "We couldn't verify your payment because the payment service is temporarily unavailable. Please try again; do not purchase a second audit.",
  canRetryPayment: true,
});

const paymentAlreadyClaimed = (): PaymentVerification => ({
  ok: false,
  status: 402,
  message: "This payment was already claimed by an audit request. Each payment covers one run.",
  canRetryPayment: false,
});

function isMissingStripeResource(error: unknown): boolean {
  return (
    error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing"
  );
}

function isConcurrentConsumptionClaim(error: unknown): boolean {
  return (
    error instanceof Stripe.errors.StripeIdempotencyError ||
    (error instanceof Stripe.errors.StripeError && error.code === "idempotency_key_in_use")
  );
}

function logStripeFailure(operation: string, error: unknown): void {
  const requestId =
    error instanceof Stripe.errors.StripeError && error.requestId
      ? ` requestId=${error.requestId}`
      : "";
  console.error(`[evidence-ledger] Stripe ${operation} failed.${requestId}`);
}

function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error("Server is missing STRIPE_SECRET_KEY.");
  }
  return new Stripe(key);
}

// Creates a one-time $10 Checkout session bound to a document hash. The
// document itself is never sent to Stripe - only its SHA-256.
export async function createAuditCheckoutSession(
  docHash: string,
  origin: string,
  workflow: PaymentWorkflow = "internal",
): Promise<string> {
  const stripe = getStripe();
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: PRICE_USD_CENTS,
          product_data: {
            name: workflow === "source-pack" ? SOURCE_PACK_PRODUCT_NAME : PRODUCT_NAME,
          },
        },
      },
    ],
    metadata: { el_doc_hash: docHash, el_workflow: workflow },
    success_url: `${origin}/?workflow=${workflow}&cs={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?workflow=${workflow}&canceled=1`,
  });
  if (!session.url) {
    throw new Error("Stripe did not return a Checkout URL.");
  }
  return session.url;
}

// Server-side verification with no client-side trust. Accepts only a session
// that is (1) real, (2) paid, (3) for the configured price, (4) created
// within the validity window, and (5) bound to this exact document hash.
// Then claims the PaymentIntent with a fixed idempotency key plus a unique
// token before model work begins. Concurrent parameter sets conflict at
// Stripe, so only the winning request can start an audit.
export async function verifyAndConsumePaidSession(
  sessionId: string,
  docHash: string,
  workflow: PaymentWorkflow = "internal",
): Promise<PaymentVerification> {
  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (error) {
    logStripeFailure("initialization", error);
    return paymentServiceUnavailable();
  }
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["payment_intent"],
    });
  } catch (error) {
    if (!isMissingStripeResource(error)) {
      logStripeFailure("session retrieval", error);
      return paymentServiceUnavailable();
    }
    return {
      ok: false,
      status: 402,
      message: "We couldn't find that payment session. Please pay for the audit first.",
      canRetryPayment: false,
    };
  }

  const pi = session.payment_intent;
  if (session.payment_status === "paid" && (!pi || typeof pi === "string")) {
    return {
      ok: false,
      status: 402,
      message: "We couldn't verify this payment. Please contact us.",
      canRetryPayment: true,
    };
  }

  const verdict = evaluatePaidSession(
    {
      paymentStatus: session.payment_status,
      amountTotal: session.amount_total,
      currency: session.currency,
      paymentCreatedEpochSeconds:
        pi && typeof pi !== "string" ? pi.created : session.created,
      docHashInMetadata: session.metadata?.el_doc_hash,
      consumedAt:
        pi && typeof pi !== "string" ? pi.metadata?.el_consumed_at : undefined,
      expectedAmountCents: PRICE_USD_CENTS,
      validityMinutes: CHECKOUT_VALIDITY_MINUTES,
    },
    docHash,
  );
  if (!verdict.ok) return verdict;
  if (!isPaymentWorkflowCompatible(session.metadata?.el_workflow, workflow)) {
    return {
      ok: false,
      status: 402,
      message: "This payment belongs to a different Evidence Ledger workflow.",
      canRetryPayment: false,
    };
  }

  const paymentIntent = pi as Stripe.PaymentIntent;
  const consumptionToken = randomUUID();
  try {
    const claimed = await stripe.paymentIntents.update(
      paymentIntent.id,
      {
        metadata: {
          el_consumed_at: new Date().toISOString(),
          el_consumption_token: consumptionToken,
        },
      },
      {
        // Every request for this PaymentIntent shares the same idempotency key
        // but carries a unique token. Stripe accepts only one parameter set;
        // concurrent claim attempts conflict instead of all starting audits.
        idempotencyKey: `evidence-ledger-consume-${paymentIntent.id}`,
      },
    );
    if (claimed.metadata.el_consumption_token !== consumptionToken) {
      return paymentAlreadyClaimed();
    }
  } catch (error) {
    if (isConcurrentConsumptionClaim(error)) return paymentAlreadyClaimed();
    logStripeFailure("consumption claim", error);
    return paymentServiceUnavailable();
  }
  return { ok: true };
}
