# Source-pack evals

These M3 cases separate primary-memo claims from supporting exhibits. Unlike
the M1 evals, a claim cannot support itself by being repeated inside the same
document.

Run the live hosted-model harness with credentials already present in the
process environment:

```powershell
npm run eval:source-pack
```

The harness never reads `.env.local`. It reports status accuracy, exact-source
citation integrity, evidence-request coverage, token usage, embedding calls,
Anthropic calls, latency, estimated cost, and retrieval retries.

Validate the bundled no-network sample with:

```powershell
npm run eval:source-pack -- --fixture
```

Each case directory contains one primary memo, separate source files, and a
human-authored `packet.json` answer key.
