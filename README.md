# Evidence Ledger

Created by [Greg Oyan](https://greg-oyan.github.io/) · [Citation](CITATION.cff)

Greg Oyan’s document review prototype pairs claims with supporting passages and flags gaps in the source text.

Start with one claim and read the quoted passage in context. Even an exact quotation can leave part of a claim unsupported.

## Reviewing a document

Evidence Ledger is for reviewers who need to decide whether to approve a proposal,
pitch deck, or investment memo. Paste or upload the document to get a claim-by-claim report
with rubric scores, verified passages, and gaps worth asking about.

![Evidence Ledger homepage on desktop](docs/screenshot.png)

## Run locally

Use Node.js 24, as in CI:

```bash
npm ci
npm run dev
```

Open <http://localhost:3000> and select **Watch the free demo**. It replays a
labeled synthetic sample without an Anthropic or Stripe key and costs nothing.
Live checkout and audits require `STRIPE_SECRET_KEY` and `ANTHROPIC_API_KEY`,
respectively, in the server environment (or in a gitignored `.env.local`).
Leave them unset for demo-only use. Live audits incur Anthropic usage charges;
self-hosting the demo on an existing machine has no required monthly service fee.

To run the no-key checks used by CI:

```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
npx playwright install chromium
npx playwright test
```

## Limits and export

- The audit reviews text, up to 60,000 characters and subject to the
  audit token budget. It does not check claims against outside sources or prove
  that a claim is false. Read each quoted passage in context before deciding.
- Upload supports PDF, DOCX, PPTX, XLSX, and UTF-8 TXT. The application accepts
  files up to 15 MB when self-hosted; Vercel's function request limit is 4.5 MB
  including multipart overhead. For larger files, split the document or paste the text.
- Open a quotation to highlight it in the extracted text of its page, slide, cell,
  or paragraph. The viewer does not reproduce the original layout or OCR scanned
  images. Word uses paragraphs unless page breaks are present; Excel reads stored
  cell values rather than recalculating formulas. Editing imported text switches
  future audits to paragraph references.
- Documents and ledgers are not stored on the server. Checkout recovery uses
  browser-tab session storage. Live audits send the document to Anthropic.
  For an upload or a subsequent audit, checkout opens separately so source
  locations and prior reports can stay in memory. Keep the original tab open.
- Export reports to Word, PDF, CSV, or JSON. The browser generates the files
  without server storage or a share link. PDF uses a standard font and
  transliterates or replaces characters outside ASCII; use Word or JSON to
  preserve the original text. CSV protects spreadsheet cells from formula input.
- Compare against the last completed audit in this tab or an exported JSON
  report. The rubric is a set of fields, not a single numeric score. Reports
  are not kept between browser sessions.
- **Delete my data** clears the editor, reports, and checkout recovery in this
  tab. It does not remove downloaded files or reverse a payment.
- An already loaded demo can replay offline; checkout and live audits need a connection.

## Paid audit retry and background jobs

- Each verified payment covers one audit, with one automatic retry if the first
  attempt fails and the token budget allows it. Both attempts share one budget.
  When the budget runs out or the retry fails, the app asks Stripe for a refund
  using the same refund idempotency key for that payment. If Stripe cannot accept
  the refund, keep the receipt and contact the site operator rather than paying again.
- Background jobs are off by default. Set `EVIDENCE_LEDGER_BACKGROUND_JOBS=1`
  on a single, continuously running Node.js instance (for example, `npm run
  build` then `npm run start` on an existing machine, with no added monthly
  service fee). Audits of 10,000 characters or more can then continue after the
  browser tab closes, once the app confirms the job started.
- On return, the browser reconnects using only an opaque job ID. Do not share a
  job-status URL: its ID grants access to that report until it expires or is
  deleted. The server keeps job metadata and the report in memory for at most
  30 minutes from creation; the raw document is held only while processing.
  After a reload, verified excerpts remain available in the report, but original
  upload locations are not reconstructed. **Delete my data** purges accessible
  job records; it does not cancel an already paid run or reverse a payment.
- The job store is not shared across processes or restart-safe. Vercel and
  unconfigured servers use the existing tab-bound stream, even for long
  documents; Vercel cannot guarantee that job creation and polling reach the
  same process. A deployment timeout or process crash can interrupt retry or
  refund processing; no new service or persistent backend is provisioned.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
