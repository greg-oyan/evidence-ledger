# Evidence Ledger: Plan of Record (condensed)

Promise: turn any proposal into a cited, claim-by-claim review. Before you
approve it, verify it.

Buyer: document reviewers, never authors. First paid market: pitch deck
and investment memo review. Demo skin: AI Adoption Plan Reviewer.

Locked decisions:
- Stateless by default: nothing persisted server-side in v1.
- No retrieval infrastructure in v1: full document in context every pass.
- No citation, no flag: every flag points to a verbatim passage verified
  by exact string match, or a documented absence.
- Absence requires surviving three independent search passes and is always
  phrased "No supporting passage found in 3 passes."
- Precision over recall: zero false flags is a shipping blocker; imperfect
  recall is an iteration target.
- Rubric is fixed, visible in the UI, and versioned (v1.0).
- v1 excludes: web verification, uploaded source packs, team workspaces,
  auth, payments (arrives Milestone 2), file upload (Milestone 3),
  analytics, integrations.

Milestones: M1 paste-to-audit (this build). M2 Stripe Checkout plus
landing page. M3 PDF/docx upload plus report export. M4 concierge tier
plus launch posts. M5 AI Tinkerers demo skin.

Eval gate completing M1 (done by Gregory after merge): ten synthetic test
documents with hand-authored answer keys; zero false flags required, at
least 80 percent of planted unsupported claims caught.
