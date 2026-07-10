# Evidence Ledger

A stateless web app for document reviewers. Paste a document, receive an
evidence ledger: every major claim extracted, classified, scored against a
fixed rubric, and either matched to verbatim supporting passages or flagged
with a documented absence.

The plan of record is PLAN.md. Read it before any work. Where this file
and PLAN.md conflict, PLAN.md wins.

## Hard rules

- Never commit directly to master. All work happens on feature branches,
  merged by PR only. Open PRs with gh pr create.
- Never modify CLAUDE.md or PLAN.md without an explicit instruction.
- Never commit secrets. ANTHROPIC_API_KEY lives in .env.local (gitignored)
  and in Vercel environment variables. It must never appear in client-side
  code or any committed file.
- No new npm dependencies beyond Next.js, React, Tailwind, zod, and
  @anthropic-ai/sdk without flagging the addition and reason in the PR.
- No database, no auth, no persistence, no analytics, no external network
  calls other than the Anthropic API. Milestone 1 is stateless by design.
- Every citation rendered in the UI must pass the deterministic
  string-match verifier. No unverified citation may ever render.
- Absence language is always hedged: "No supporting passage found in 3
  passes," never "unsupported" or "false."
- All sample/demo content must be clearly labeled synthetic in the UI and
  listed in the PR description for review.
- Changes to external accounts (Vercel settings, GitHub settings, Stripe,
  billing) require asking Gregory first, even when told to work
  autonomously. Repo code changes remain autonomous.

## PR description requirements

Every PR must include: what was built; how each acceptance criterion was
verified by actually running it, with results quoted; every piece of
generated content (sample documents, pipeline prompt wording, UI copy)
listed for review; and any judgment calls made beyond the written spec,
flagged explicitly rather than included silently.

## Conventions

- Next.js App Router, TypeScript strict mode, Tailwind.
- Dark theme brand system: background #0A0A0A, Inter font, primary
  #2D8FCF, accent #D85A30.
- All model calls go through a single MODEL constant in one config file.
- All pipeline outputs are JSON validated with zod. A pass returning
  invalid JSON retries once with the validation error included in the
  retry prompt, then fails loudly.
