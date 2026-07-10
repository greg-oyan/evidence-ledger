// Server-only Stripe integration. The client never talks to Stripe directly:
// it receives a hosted Checkout URL from /api/checkout and later presents the
// session id to /api/audit, which verifies everything server-side.

import Stripe from "stripe";
import { CHECKOUT_VALIDITY_MINUTES, PRICE_USD_CENTS, PRODUCT_NAME } from "./config";
import {
  isWithinCheckoutWindow,
  type PaymentVerification,
} from "./payment";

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
          product_data: { name: PRODUCT_NAME },
        },
      },
    ],
    metadata: { el_doc_hash: docHash },
    success_url: `${origin}/?cs={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?canceled=1`,
  });
  if (!session.url) {
    throw new Error("Stripe did not return a Checkout URL.");
  }
  return session.url;
}

// Server-side verification with no client-side trust. Accepts only a session
// that is (1) real, (2) paid, (3) for the configured price, (4) created
// within the validity window, and (5) bound to this exact document hash.
// Then marks the payment intent consumed via Stripe metadata so the same
// session cannot fund a second audit - Stripe itself is the only state store
// we have, and this bounds replay to the metadata-write race (~seconds)
// instead of the full validity window.
export async function verifyAndConsumePaidSession(
  sessionId: string,
  docHash: string,
): Promise<PaymentVerification> {
  const stripe = getStripe();
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["payment_intent"],
    });
  } catch {
    return {
      ok: false,
      status: 402,
      message: "We couldn't find that payment session. Please pay for the audit first.",
    };
  }

  if (session.payment_status !== "paid") {
    return {
      ok: false,
      status: 402,
      message: "This payment hasn't completed. Please finish checkout, then try again.",
    };
  }
  if (session.amount_total !== PRICE_USD_CENTS || session.currency !== "usd") {
    return {
      ok: false,
      status: 402,
      message: "This payment doesn't match the audit price.",
    };
  }
  if (!isWithinCheckoutWindow(session.created)) {
    return {
      ok: false,
      status: 402,
      message: `This payment session has expired (audits must start within ${CHECKOUT_VALIDITY_MINUTES} minutes of payment). Please contact us for a refund or a fresh session.`,
    };
  }
  if (session.metadata?.el_doc_hash !== docHash) {
    return {
      ok: false,
      status: 402,
      message:
        "This payment was made for a different document. Paste exactly the document you paid to audit, or purchase a new audit.",
    };
  }

  const pi = session.payment_intent;
  if (!pi || typeof pi === "string") {
    return {
      ok: false,
      status: 402,
      message: "We couldn't verify this payment. Please contact us.",
    };
  }
  if (pi.metadata?.el_consumed_at) {
    return {
      ok: false,
      status: 402,
      message:
        "This payment was already used for an audit. Each $10 payment covers one audit run.",
    };
  }
  await stripe.paymentIntents.update(pi.id, {
    metadata: { ...pi.metadata, el_consumed_at: new Date().toISOString() },
  });
  return { ok: true };
}
