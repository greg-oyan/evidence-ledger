# Evidence Ledger: Plan of Record

Promise: turn a proposal and its supporting source pack into a cited,
claim-by-claim verification ledger. Before you approve it, verify it.

Buyer: document reviewers, never authors. First paid market: pitch deck,
investment memo, procurement, and operating-plan review.

## Product direction

The flagship workflow is source-pack verification: the reviewer supplies one
primary memo or proposal plus the exhibits that are supposed to support it.
Claims are extracted from the primary memo only. Evidence is retrieved from
the exhibits, judged for entailment/scope/contradiction, then passed through a
deterministic exact-string verifier before any citation can render.

The original same-document workflow remains available as a secondary
"internal consistency audit." It checks whether a document supports and
contradicts its own claims; it does not claim external verification.

## Locked trust and security decisions

- Stateless by default: uploaded documents are processed in memory during the
  request and are not persisted server-side.
- Hosted embeddings retrieve bounded candidate chunks only. Embedding scores
  never assign a final verification status.
- Anthropic judges only the primary-memo claim and bounded retrieved chunks;
  the entire source pack is not sent through every model call.
- No citation, no status: a quoted passage must exact-match the parsed source
  after the documented whitespace/punctuation normalization. Model-provided
  filenames, page numbers, and section identifiers are replaced with trusted
  parser metadata.
- Final source-pack statuses are deterministic and limited to: Verified by
  source; Partially verified; Source conflicts with claim; Evidence not
  provided; Not independently verifiable.
- Every non-verified claim includes a specific evidence request.
- Retrieval is bounded by a fixed candidate count and retry limit, records
  every attempt, and stops when evidence is sufficient, the claim is not
  independently verifiable, or the retry cap is reached.
- Stripe verification remains server-side, one-use, amount/currency checked,
  time bounded, and cryptographically bound to the exact audit input. A
  source-pack payment is bound to a canonical hash of the memo, filenames,
  media types, and original source bytes.
- The free demos are bundled synthetic fixtures and make no paid API calls.
- Precision remains the shipping priority: a false verified citation is a
  blocker; missed evidence is an iteration target.

## Milestone sequence

- M1 — paste-to-audit internal consistency ledger: complete.
- M2 — Stripe Checkout, payment hardening, cost controls, recovery, and paid
  landing page: complete.
- M3 — source-pack verification with PDF/DOCX/TXT/CSV parsing, hosted semantic
  retrieval, bounded retrieval retries, source-grounded statuses, synthetic
  sample pack, metrics, and packet eval harness: current.
- M4 — report export, operator tooling for post-payment failures, larger
  customer-packet evals, and production reliability hardening.
- M5 — concierge review tier, launch materials, and first-customer workflow.
- M6 — AI Tinkerers demo skin and integrations, only after the core reviewer
  workflow meets its eval gates.

## M3 acceptance gate

- Parser, metadata, exact-quote, status, retry-limit, contradiction,
  missing-evidence, limits, and no-persistence tests pass.
- A realistic synthetic packet produces at least one of each source-pack
  status, with every rendered quote verified against its named parsed source.
- The measured report exposes token usage, embedding and Anthropic call counts,
  latency, estimated cost, and retrieval retries.
- Existing M2 tests, free demo, payment behavior, responsive layout, and
  internal consistency audit remain intact.
