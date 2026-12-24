# Eval harness

Runs the full seven-pass pipeline against a set of documents with
hand-authored answer keys, and scores the results against the M1 quality
gate: **zero false flags** (hard fail) and **at least 80% recall** of
planted unsupported claims (judged by you against the printed summary).

## Usage

```
npm run eval                     # uses ./eval/docs and ./eval/keys
npm run eval -- --dir <path>     # any directory containing docs/ and keys/
npm run eval -- --include-drafts # local draft review only; never publishes results
```

Requires `ANTHROPIC_API_KEY` (read from the environment or `.env.local`).
Each document costs roughly $0.10-0.75 in API usage depending on length.
Exit code is nonzero if any false flag is found or any document fails to
run; recall below 80% does not fail the exit code — that judgment is part
of the human gate.

## Layout

```
eval/
  docs/<name>.txt    the document, exactly as it would be pasted
  keys/<name>.json   the answer key for docs/<name>.txt (same basename)
```

## Key schema

```json
{
  "status": "pending_greg_approval",
  "description": "optional free-text note about this document",
  "supported": [
    { "id": "short-label", "quote": "verbatim snippet from the document" }
  ],
  "unsupported": [
    { "id": "short-label", "quote": "verbatim snippet from the document" }
  ],
  "contradictions": [
    { "id": "short-label", "quoteA": "verbatim snippet", "quoteB": "verbatim snippet" }
  ]
}
```

- **`status`**: newly drafted keys stay `pending_greg_approval` until Greg
  reviews and approves them. Set it to `approved` only after that review.
  Omitted status is treated as approved for the existing worked example.

- **`quote` / `quoteA` / `quoteB`** must be verbatim snippets copied from the
  document — pick the sentence (or a distinctive fragment of the sentence)
  where the claim is made. The harness matches a key entry to an extracted
  claim when the normalized quote is contained in the claim's verbatim
  source sentence (the same whitespace/punctuation normalization the
  citation verifier uses). Short distinctive fragments are more robust than
  full sentences.
- **`supported`**: claims the document genuinely corroborates elsewhere. If
  the pipeline marks a matching claim "No support found", that is a **false
  flag** and the run fails.
- **`unsupported`**: planted claims with no corroboration in the document.
  **Recall** is the fraction of these whose matching claim was marked
  "No support found". An entry whose quote matches no extracted claim counts
  as a miss and is printed as a note (the pipeline never saw it as a claim).
- **`contradictions`**: internal contradictions; caught when any claim
  matching either quote comes back with `contradicted: true`.
- Claims in the document that appear in none of the three lists are not
  scored — list only the claims you have hand-verified.

## Worked example

`docs/sample-memo.txt` + `keys/sample-memo.json` cover the synthetic
Meridian Analytics memo bundled with the app (the same text behind the
"Load Sample Document" button). The key follows the planted structure
documented in `src/lib/sample.ts`. Use it as the format reference for the
ten real gate documents — and write those keys by hand; the gate is only
meaningful if the keys are human-authored.

The other documents are synthetic drafts across memos, budgets, grant
applications, business cases, nonprofit plans and technical proposals.
Their draft keys and documents are excluded from the public benchmark
until Greg approves the keys. They are not served by the web app.

## Repeated metrics and model comparison

Run locally with Node 24. Both commands exit without calling the API
when `ANTHROPIC_API_KEY` is missing or `--live` is omitted. Only use
`--live` when API charges have been authorized.

```sh
npm run eval:metrics -- --live           # default: five runs per approved document
npm run eval:compare -- --live --runs 5  # same pipeline/prompt/cache policy across models
```

The comparison uses the app's configured Sonnet model, Claude Haiku 4.5,
and Claude Opus 4.6. All three use the existing Anthropic API and the
same key; the app's production model is unchanged. An API or pipeline
failure leaves that model's previous results intact and sets a nonzero
exit code. No partial batch is presented as a completed benchmark.

- Precision is keyed true positives divided by all keyed flags; unkeyed
  claims do not count. Each key entry counts once per document run.
- Recall divides keyed true positives by all keyed unsupported entries,
  including those that were not extracted. Miss records list each
  affected extraction, or `Not extracted` for a missing claim.
- Agreement compares sets of extracted statuses for each key entry,
  within each document. A missing observation disagrees with an extracted
  one. All-missing entries (or all-missing pairs for pairwise agreement)
  are excluded. Undefined rates are `null`, not zero.
- Usage includes the mean per completed document run and the total for
  the batch, in USD (estimated from standard API prices and cache rates),
  tokens and seconds.

The scripts merge their completed batches into `eval/results/latest.json`.
Review the artifact before sharing it, then include it in the next
`npm run build` to publish it at `/accuracy`. Without an artifact the page
says Pending. This page adds no new service and no monthly cost on the
existing deployment, or on a local build; optional live API runs have
usage-based charges and are off by default.
