// Single source of truth for model selection, pricing, and audit limits.

// Paid audits run on this model. Pinned; M1 production ran this exact string.
export const MODEL = "claude-sonnet-4-6";

// Reserved for future free-tier features that call the API. The M2 free tier
// is a precomputed replay and never calls the API, so this is defined but
// intentionally unused at runtime.
export const FREE_MODEL = "claude-haiku-4-5";

// Pricing for cost estimation only (USD per million tokens, claude-sonnet-4-6).
export const INPUT_PRICE_PER_MTOK = 3.0;
export const OUTPUT_PRICE_PER_MTOK = 15.0;
export const CACHE_WRITE_MULTIPLIER = 1.25; // 5-minute-TTL cache writes
export const CACHE_READ_MULTIPLIER = 0.1;

export const MAX_DOCUMENT_CHARS = 60_000;

// Per-pass output ceiling. Non-streaming requests above ~16K risk SDK timeouts.
export const MAX_TOKENS_PER_PASS = 16_000;

// Hard cap on total tokens (input + cache + output) a single audit may
// consume across all passes and retries. Measured M1 sample audit: ~24K
// total on a 5,503-char document. The 60,000-char maximum document is ~11x
// that input volume (~120K estimated at ~3.5 chars/token x 7 passes), so
// 300K = worst-case estimate x ~2.5 safety factor for retries and dense
// documents. Overridable via the AUDIT_TOKEN_BUDGET env var (used by tests
// and the budget-failure acceptance check); server-side only.
export const AUDIT_TOKEN_BUDGET =
  Number(process.env.AUDIT_TOKEN_BUDGET ?? "") > 0
    ? Number(process.env.AUDIT_TOKEN_BUDGET)
    : 300_000;

// Rough chars-per-token divisor for the pre-flight budget estimate.
export const CHARS_PER_TOKEN_ESTIMATE = 3.5;

export const RUBRIC_VERSION = "1.0";

// ---------------------------------------------------------------------------
// Payment (Stripe) - price and product name configured here, nowhere else.
// ---------------------------------------------------------------------------
export const PRICE_USD_CENTS = 1000; // $10.00, one-time, per audit
export const PRICE_DISPLAY = "$10";
export const PRODUCT_NAME = "Evidence Ledger - single document audit";

// A paid Checkout session is accepted only within this window of its
// creation. Long enough to complete payment and return; short enough to
// bound replay of a paid session (we have no database - see PR notes).
export const CHECKOUT_VALIDITY_MINUTES = 30;
