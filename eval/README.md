# Eval harness

This directory now contains two separate eval families:

- The legacy `npm run eval` harness below measures the M1/M2 same-document
  internal-consistency audit.
- `npm run eval:source-pack` measures M3 packets whose claims live in a primary
  memo and whose evidence lives in separate exhibits. See
  `eval/source-packs/README.md`.

Runs the full seven-pass pipeline against a set of documents with
hand-authored answer keys, and scores the results against the M1 quality
gate: **zero false flags** (hard fail) and **at least 80% recall** of
planted unsupported claims (judged by you against the printed summary).

## Usage

```
npm run eval                     # uses ./eval/docs and ./eval/keys
npm run eval -- --dir <path>     # any directory containing docs/ and keys/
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
