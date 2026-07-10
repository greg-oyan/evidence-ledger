# Evidence Ledger

Evidence Ledger turns a primary memo and its supporting source pack into a
cited, claim-by-claim verification ledger. The original same-document audit
remains available as a secondary internal-consistency workflow.

## M3 architecture

1. The server parses PDF, DOCX, TXT, and CSV sources in request memory.
2. Anthropic extracts claims from the primary memo only.
3. Hosted Hugging Face embeddings rank bounded candidate source chunks.
4. A maximum three-attempt retrieval loop can expand the query, try alternate
   terminology, and route to likely files.
5. Anthropic judges entailment, scope, and contradiction over the claim and
   retrieved candidates only.
6. Deterministic code verifies every proposed quote against the parsed chunk,
   restores trusted filename/page/section metadata, and assigns the final
   source-pack status.

Embeddings never decide status, and the full source pack is not sent through
each Anthropic call.

## Limits

- One pasted primary memo: 60,000 characters maximum
- Up to 6 supporting files
- PDF, DOCX, TXT, and CSV
- 2 MiB per source file; 3 MiB total source bytes
- 40 pages per PDF; 80 PDF pages per pack
- 120,000 parsed characters per file; 240,000 per pack; 240 chunks total
- 5 candidate chunks per retrieval attempt; 3 attempts maximum
- 180,000 measured Anthropic tokens per source-pack verification

The upload envelope stays below Vercel's 4.5 MiB Function request limit.

## Configuration

All credentials are server-only. Never prefix them with `NEXT_PUBLIC_`.

- `ANTHROPIC_API_KEY` — claim extraction and evidence judgment
- `HF_TOKEN` (or `HUGGING_FACE_API_KEY`) — hosted feature extraction
- `STRIPE_SECRET_KEY` — Checkout creation and server-side payment verification
- `HF_EMBEDDING_COST_PER_CALL_USD` — optional nonnegative estimate used in
  report cost accounting; when omitted, the report flags HF cost as unpriced

Model names, provider choice, price, budgets, and retrieval bounds are
centralized in `src/lib/config.ts`.

## Local verification

```powershell
npm test
npm run lint
npm run build
npm run eval:source-pack -- --fixture
```

The fixture command parses and validates the bundled synthetic Northstar
packet without network or paid API calls. The live packet eval requires both
model credentials in the process environment:

```powershell
npm run eval:source-pack
```

The eval harness does not read `.env.local`.

## Privacy and payment binding

Uploaded content is held only for the current request and is not written by
the application to disk, a database, object storage, logs, Stripe, or
analytics. Hugging Face receives source chunks for embeddings. Anthropic
receives the primary memo once for claim extraction and bounded retrieved
excerpts for judging.

Stripe Checkout metadata contains only a canonical SHA-256 pack hash and a
workflow marker. The hash binds the memo text, source filenames, media types,
and original bytes. Because source files are deliberately not persisted
through the redirect, the user must reattach the exact pack before the paid
run. Payment verification and one-use consumption remain server-side.
