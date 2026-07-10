// Single source of truth for model selection, pricing, and audit limits.

// Paid audits run on this model. Pinned; M1 production ran this exact string.
export const MODEL = "claude-sonnet-4-6";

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
// Source-pack verification (M3)
// ---------------------------------------------------------------------------

// Hosted Hugging Face feature-extraction model. Embeddings are used only to
// retrieve bounded candidate chunks; they never select a rendered status.
export const EMBEDDING_MODEL = "BAAI/bge-small-en-v1.5";
export const EMBEDDING_PROVIDER = "hf-inference" as const;
export const EMBEDDING_BATCH_SIZE = 24;
export const EMBEDDING_QUERY_PREFIX =
  "Represent this sentence for searching relevant passages: ";

export const SOURCE_PACK_RUBRIC_VERSION = "source-pack-1.0";
export const MAX_SOURCE_PACK_CLAIMS = 20;
export const MAX_SOURCE_CANDIDATES_PER_ATTEMPT = 5;
export const MAX_RETRIEVAL_ATTEMPTS = 3;

// Source-pack calls send the primary memo for claim extraction, then only
// bounded candidate chunks for judging. This hard cap covers all Anthropic
// input/output across retries; the source pack itself is never sent wholesale.
export const SOURCE_PACK_TOKEN_BUDGET = 180_000;

// HF Inference pricing varies by provider/account and is not token-metered by
// this app. Keep the configurable estimate explicit instead of pretending the
// Anthropic price applies to embeddings.
const configuredEmbeddingCost = Number(
  process.env.HF_EMBEDDING_COST_PER_CALL_USD ?? "",
);
export const EMBEDDING_ESTIMATED_COST_PER_CALL_USD =
  Number.isFinite(configuredEmbeddingCost) && configuredEmbeddingCost >= 0
    ? configuredEmbeddingCost
    : 0;

// ---------------------------------------------------------------------------
// Payment (Stripe) - price and product name configured here, nowhere else.
// ---------------------------------------------------------------------------
export const PRICE_USD_CENTS = 1000; // $10.00, one-time, per audit
export const PRICE_DISPLAY = "$10";
export const PRODUCT_NAME = "Evidence Ledger - single document audit";
export const SOURCE_PACK_PRODUCT_NAME = "Evidence Ledger - source-pack verification";

// A paid Checkout session is accepted only within this window of its
// PaymentIntent creation (payment confirmation). Long enough to return and
// start the run; short enough to bound reuse without adding app persistence.
export const CHECKOUT_VALIDITY_MINUTES = 30;
