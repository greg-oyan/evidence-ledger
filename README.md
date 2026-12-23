# Evidence Ledger

Created by [Greg Oyan](https://greg-oyan.github.io/) · [Citation](CITATION.cff)

Greg Oyan’s document review prototype pairs claims with supporting passages and flags gaps in the source text.

Start with one claim and read the quoted passage in context. Even an exact quotation can leave part of a claim unsupported.

## Reviewing a document

Evidence Ledger is for reviewers who need to decide whether to approve a proposal,
pitch deck, or investment memo. Paste the document to get a claim-by-claim report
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

- The audit reviews only the pasted text, up to 60,000 characters and subject to the
  audit token budget. It does not check claims against outside sources or prove
  that a claim is false. Read each quoted passage in context before deciding.
- Documents and ledgers are not stored on the server. Checkout recovery uses
  browser-tab session storage. Live audits send the document to Anthropic.
- Select **Download report (JSON)** to keep a local copy of the completed report,
  including claim text and excerpts. The download is generated in the browser.
- An already loaded demo can replay offline; checkout and live audits need a connection.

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
