# Evidence Ledger

Evidence Ledger checks whether a document backs up its own claims. Give it a proposal, pitch deck or investment memo, and it lists each major claim beside the passages that support it, or says none was found.

**Live:** https://evidence-ledger-woad.vercel.app

![Evidence Ledger homepage on desktop](docs/screenshot.png)

## What it does

- Extracts and classifies claims with a seven-pass audit using Rubric v1.0.
- Verifies quoted passages by exact string match or reports "No supporting passage found in 3 passes."
- Parses PDF, DOCX, PPTX, XLSX, and TXT files in the browser.
- Exports reports to Word, PDF, CSV, or JSON.
- Maps assumptions and lets reviewers link claims to spreadsheet cells and stress-test model inputs.

**Why it matters:** people approve documents they didn't write and don't have time to trace. AI summaries can sound certain and still misquote. Here, code checks every quoted passage against the original text, and a quote that doesn't match never appears.

**Status:** the free demo works. Accuracy has not been benchmarked yet.

## Run it locally

Use Node.js 24:

```bash
git clone https://github.com/greg-oyan/evidence-ledger.git
cd evidence-ledger
npm ci
npm run dev
```

Open <http://localhost:3000> and select **Watch the free demo**. No API keys are needed for the synthetic demo. Optional live checkout and audits require `STRIPE_SECRET_KEY` and `ANTHROPIC_API_KEY` in a gitignored `.env.local`. Live audits incur usage charges.

## Limits, credits, and license

Audits accept up to 60,000 characters of extracted text. They do not automatically verify outside sources. The default audit flow does not retain documents or reports on the server. See [project details](docs/DETAILS.md) for export, assumption tools, background jobs, and CI checks.

Created by [Greg Oyan](https://greg-oyan.github.io/) · [Citation](CITATION.cff). No license file is currently included.
