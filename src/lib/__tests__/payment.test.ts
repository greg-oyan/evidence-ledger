import { describe, expect, it } from "vitest";
import { CHECKOUT_VALIDITY_MINUTES } from "../config";
import {
  documentHash,
  isValidDocumentHash,
  isWithinCheckoutWindow,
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

describe("isWithinCheckoutWindow", () => {
  const now = Date.now();
  const seconds = (ms: number) => Math.floor(ms / 1000);

  it("accepts a session created just now", () => {
    expect(isWithinCheckoutWindow(seconds(now), now)).toBe(true);
  });

  it("accepts a session created inside the window", () => {
    const created = seconds(now - (CHECKOUT_VALIDITY_MINUTES - 1) * 60_000);
    expect(isWithinCheckoutWindow(created, now)).toBe(true);
  });

  it("rejects a session older than the window", () => {
    const created = seconds(now - (CHECKOUT_VALIDITY_MINUTES + 1) * 60_000);
    expect(isWithinCheckoutWindow(created, now)).toBe(false);
  });

  it("rejects a session claiming to be created in the future", () => {
    const created = seconds(now + 5 * 60_000);
    expect(isWithinCheckoutWindow(created, now)).toBe(false);
  });
});
