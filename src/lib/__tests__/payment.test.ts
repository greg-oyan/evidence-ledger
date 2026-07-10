import { describe, expect, it } from "vitest";
import { CHECKOUT_VALIDITY_MINUTES, PRICE_USD_CENTS } from "../config";
import {
  documentHash,
  evaluatePaidSession,
  isPaymentWorkflowCompatible,
  isValidDocumentHash,
  isWithinPaymentWindow,
  type SessionFacts,
} from "../payment";

describe("documentHash", () => {
  it("produces a stable 64-char hex SHA-256", () => {
    const h = documentHash("hello world");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(documentHash("hello world"));
    // Known vector for sha256("hello world")
    expect(h).toBe("b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9");
  });

  it("differs for different documents, including whitespace differences", () => {
    expect(documentHash("doc a")).not.toBe(documentHash("doc b"));
    expect(documentHash("doc a")).not.toBe(documentHash("doc a "));
  });
});

describe("isValidDocumentHash", () => {
  it("accepts a real hash and rejects malformed values", () => {
    expect(isValidDocumentHash(documentHash("x"))).toBe(true);
    expect(isValidDocumentHash("")).toBe(false);
    expect(isValidDocumentHash("abc")).toBe(false);
    expect(isValidDocumentHash("Z".repeat(64))).toBe(false);
    expect(isValidDocumentHash(42)).toBe(false);
    expect(isValidDocumentHash(null)).toBe(false);
  });
});

describe("evaluatePaidSession", () => {
  const now = Date.now();
  const goodHash = documentHash("my document");
  const freshFacts = (overrides: Partial<SessionFacts> = {}): SessionFacts => ({
    paymentStatus: "paid",
    amountTotal: PRICE_USD_CENTS,
    currency: "usd",
    paymentCreatedEpochSeconds: Math.floor(now / 1000) - 60,
    docHashInMetadata: goodHash,
    consumedAt: undefined,
    expectedAmountCents: PRICE_USD_CENTS,
    validityMinutes: CHECKOUT_VALIDITY_MINUTES,
    ...overrides,
  });

  it("accepts a paid, recent, unconsumed session bound to this document", () => {
    expect(evaluatePaidSession(freshFacts(), goodHash, now)).toEqual({ ok: true });
  });

  it("rejects an unpaid session", () => {
    const v = evaluatePaidSession(freshFacts({ paymentStatus: "unpaid" }), goodHash, now);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.message).toContain("hasn't completed");
  });

  it("rejects a session with the wrong amount or currency", () => {
    const wrongAmount = evaluatePaidSession(freshFacts({ amountTotal: 100 }), goodHash, now);
    expect(wrongAmount.ok).toBe(false);
    const wrongCurrency = evaluatePaidSession(freshFacts({ currency: "eur" }), goodHash, now);
    expect(wrongCurrency.ok).toBe(false);
  });

  it("rejects a session created outside the validity window", () => {
    const stale = freshFacts({
      paymentCreatedEpochSeconds:
        Math.floor(now / 1000) - (CHECKOUT_VALIDITY_MINUTES + 1) * 60,
    });
    const v = evaluatePaidSession(stale, goodHash, now);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.message).toContain("expired");
  });

  it("rejects a session paid for a different document", () => {
    const v = evaluatePaidSession(freshFacts(), documentHash("some other document"), now);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.message).toContain("different audit input");
  });

  it("rejects replay of an already-consumed session within the window", () => {
    const consumed = freshFacts({ consumedAt: new Date(now - 30_000).toISOString() });
    const v = evaluatePaidSession(consumed, goodHash, now);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.message).toContain("already used");
  });
});

describe("isPaymentWorkflowCompatible", () => {
  it("treats legacy untagged sessions as internal audits", () => {
    expect(isPaymentWorkflowCompatible(undefined, "internal")).toBe(true);
    expect(isPaymentWorkflowCompatible(undefined, "source-pack")).toBe(false);
  });

  it("requires the tagged workflow to match", () => {
    expect(isPaymentWorkflowCompatible("source-pack", "source-pack")).toBe(true);
    expect(isPaymentWorkflowCompatible("source-pack", "internal")).toBe(false);
    expect(isPaymentWorkflowCompatible("internal", "source-pack")).toBe(false);
  });
});

describe("isWithinPaymentWindow", () => {
  const now = Date.now();
  const seconds = (ms: number) => Math.floor(ms / 1000);

  it("accepts a session created just now", () => {
    expect(isWithinPaymentWindow(seconds(now), CHECKOUT_VALIDITY_MINUTES, now)).toBe(true);
  });

  it("accepts a session created inside the window", () => {
    const created = seconds(now - (CHECKOUT_VALIDITY_MINUTES - 1) * 60_000);
    expect(isWithinPaymentWindow(created, CHECKOUT_VALIDITY_MINUTES, now)).toBe(true);
  });

  it("rejects a session older than the window", () => {
    const created = seconds(now - (CHECKOUT_VALIDITY_MINUTES + 1) * 60_000);
    expect(isWithinPaymentWindow(created, CHECKOUT_VALIDITY_MINUTES, now)).toBe(false);
  });

  it("rejects a session claiming to be created in the future", () => {
    const created = seconds(now + 5 * 60_000);
    expect(isWithinPaymentWindow(created, CHECKOUT_VALIDITY_MINUTES, now)).toBe(false);
  });

  it("uses the supplied validity window", () => {
    const created = seconds(now - 6 * 60_000);
    expect(isWithinPaymentWindow(created, 5, now)).toBe(false);
    expect(isWithinPaymentWindow(created, 10, now)).toBe(true);
  });
});
