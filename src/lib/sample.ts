// Synthetic sample pitch memo, bundled for the "Load Sample Document" button.
// Meridian Analytics is a fictional company; every figure is invented.
//
// Planted claim quality (for pipeline evaluation):
// - Fully supported: 38 paying customers, $555K ARR (corroborated by the plan
//   breakdown), 71% pilot-to-paid conversion (17 of 24 pilots).
// - Weakly supported: "cuts reporting time" (single anecdote, no measurement),
//   "sales cycle is shortening" (assertion with only adjacent color).
// - No support (>=3): 124% net revenue retention; SOC 2 Type II certification;
//   "only platform" uniqueness claim; $18B market projection.
// - Internal contradiction: CAC "held steady at $1,900" (Unit Economics) vs
//   "acquire a customer for under $1,200" (Financials & Ask).

export const SAMPLE_LABEL = "Synthetic sample";

export const SAMPLE_DOCUMENT = `MERIDIAN ANALYTICS - SERIES A INVESTMENT MEMO

Summary

Meridian Analytics sells a reporting automation platform to mid-market operations teams. We have 38 paying customers, annual recurring revenue of $555,000, and a pilot-to-paid conversion rate of 71%. Our net revenue retention is 124%. We are raising $4 million to expand the sales team and accelerate product development. We recommend closing this round before the end of Q3 so we can hire ahead of the fall selling season.

Problem

Mid-market companies run their operations across a patchwork of tools: a CRM, a data warehouse, spreadsheets, and email. Producing a weekly operations report means an analyst spends hours exporting, reconciling, and formatting data by hand. The people closest to the numbers spend their time assembling reports instead of acting on them. We believe the mid-market is badly underserved here: enterprise BI suites are too heavy and too expensive, while lightweight dashboard tools do not handle reconciliation at all.

Product

Meridian connects to a company's CRM and data warehouse, reconciles overlapping records between the two, and produces scheduled operational reports that match the format teams already use. The reconciliation engine matches accounts, orders, and activity records across systems using configurable rules, then surfaces every mismatch for a human to resolve once; the resolution is remembered and applied automatically from then on. Reports are delivered on a schedule to email or Slack in the team's existing template, so nobody has to learn a new dashboard. Setup takes under a day for standard configurations. We are the only platform that reconciles warehouse and CRM data in real time. Meridian is SOC 2 Type II certified. One customer, a 300-person logistics firm, told us their Monday operations review now starts with a Meridian report instead of a two-hour spreadsheet scramble, which is why we say Meridian cuts reporting time dramatically for operations teams.

Traction

38 companies pay for Meridian today: 29 on the Growth plan at $850 per month and 9 on the Enterprise plan at $2,400 per month. That plan mix works out to $555,000 in annual recurring revenue. We ended last year with 21 paying customers; the 17 pilot conversions signed since then brought us to 38. Of the 24 structured pilots we ran over the last twelve months, 17 converted to paid contracts. Pilots start as four-week engagements with a defined report catalog, which is why conversion holds up: by the end of week four the customer's own weekly reports are already running on Meridian. Our sales cycle is shortening as the product matures. Referrals from existing customers now open roughly a third of new pilot conversations.

Market

We target operations teams at companies between 100 and 2,000 employees, a segment enterprise BI vendors treat as an afterthought. Industry analysts project mid-market spend on business intelligence and reporting tools to reach $18 billion by 2029. Our current customers span logistics, distribution, field services, and healthcare staffing, which suggests the reconciliation problem is horizontal rather than industry-specific. These companies are large enough to run a CRM and a warehouse side by side, but rarely large enough to staff a dedicated data team, which is exactly the gap Meridian fills.

Business Model and Unit Economics

We sell annual contracts billed monthly, with pricing tiered by connector count and report volume. The Growth plan at $850 per month covers two source systems; the Enterprise plan at $2,400 per month adds unlimited connectors, custom reconciliation rules, and a dedicated support channel. Customer acquisition cost has held steady at $1,900 over the past year, driven by founder-led sales and customer referrals. Because customers embed Meridian reports into their weekly operating routines, the product becomes the system of record for how the business is discussed, and expansion into adjacent departments follows naturally.

Team

Meridian was founded by two of us: a former operations director at a national distribution company and a data engineer who built internal reconciliation tooling at a logistics unicorn. The full team is nine people today: five engineers, two in go-to-market, and the two founders. We have hired deliberately, prioritizing engineers who have owned data-quality problems in production.

Competition

Enterprise BI suites compete for the same budget line but lose mid-market deals on implementation cost and time. Lightweight dashboard tools are cheap but push the reconciliation work back onto the analyst. In seven of our last ten competitive deals, the alternative the customer seriously considered was not another vendor but continuing to build reports by hand. Causing teams to abandon manual reporting, not displacing another tool, is what drives our growth.

Financials and Ask

We are raising $4 million on the strength of efficient growth: we acquire a customer for under $1,200 each, and payback on the Growth plan lands inside two quarters. The round funds eight additional hires, five of them in sales, plus connector coverage for the three warehouse platforms most requested by prospects. At our current trajectory we project crossing $2 million in annual recurring revenue within 18 months of closing. We are targeting a close by September 30.

(This is a synthetic sample document for product demonstration. Meridian Analytics is a fictional company and every figure above is invented.)`;

const sampleParagraphs = SAMPLE_DOCUMENT.split("\n\n");
export const SAMPLE_EXCERPT = ["Summary", "Traction", "Financials and Ask"]
  .flatMap((heading) => {
    const start = sampleParagraphs.indexOf(heading);
    return sampleParagraphs.slice(start, start + 2);
  })
  .concat(sampleParagraphs.slice(-1))
  .join("\n\n");
