// Single source of truth for model selection and audit limits.

export const MODEL = "claude-sonnet-4-6";

// Pricing for cost estimation only (USD per million tokens, claude-sonnet-4-6).
export const INPUT_PRICE_PER_MTOK = 3.0;
export const OUTPUT_PRICE_PER_MTOK = 15.0;

export const MAX_DOCUMENT_CHARS = 60_000;

// Per-pass output ceiling. Non-streaming requests above ~16K risk SDK timeouts.
export const MAX_TOKENS_PER_PASS = 16_000;

export const RUBRIC_VERSION = "1.0";
