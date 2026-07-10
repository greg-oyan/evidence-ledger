import type { SourcePackReport } from "./types";

export const SAMPLE_SOURCE_PACK_LABEL = "Synthetic Northstar clinic packet";

export const SAMPLE_PRIMARY_MEMO = `Northstar Regional Clinic Network
AI Intake Pilot Investment Memo
Prepared for the Capital Review Committee

The twelve-week pilot reduced median patient intake time by 32% across the Pine Street and Harbor clinics.

The training program reached 95% of clinic staff before the pilot began.

The proposed production license will cost $180,000 per year.

The vendor completed an independent HIPAA penetration test within the last twelve months and resolved every high-severity finding.

Given these results, expanding the pilot is the most prudent path forward for the network.
`;

export const SAMPLE_SOURCE_FILES = [
  {
    name: "Exhibit-A-Pilot-Metrics.txt",
    type: "text/plain",
    text: `Northstar AI Intake Pilot - Independent Operations Summary
Reporting period: January 8 through March 29, 2026

The median patient intake time fell from 18.4 minutes to 12.5 minutes across the Pine Street and Harbor clinics, a 32% reduction.

The measurement used 4,812 completed intake encounters and excluded canceled appointments.
`,
  },
  {
    name: "Exhibit-B-Training-Roster.csv",
    type: "text/csv",
    text: `metric,population,completed,total,rate
Training completion,frontline intake staff,76,80,95%
`,
  },
  {
    name: "Exhibit-C-Vendor-Proposal.txt",
    type: "text/plain",
    text: `Northstar production subscription proposal
Version 3.2 - June 14, 2026

The annual production subscription is $240,000 for two clinics and includes standard support.

Security documentation included with this proposal: SOC 2 Type II report dated November 2025. No penetration-test report is included in this packet.
`,
  },
] as const;

const verifiedAttempt = {
  attempt: 1,
  strategy: "semantic" as const,
  query: "pilot median intake time reduction across Pine Street and Harbor clinics",
  candidateChunkIds: ["source-1:document:0"],
  scores: [0.9214],
  reason: "The operations summary directly reports the metric, baseline, result, and clinic scope.",
  evidenceSufficient: true,
  latencyMs: 612,
};

export const SAMPLE_SOURCE_PACK_REPORT: SourcePackReport = {
  packHash: "f6c26182997e4f9649f6f6f3f5e17a18d31c88ee8d44166fc857d41f2de29879",
  primaryMemoFilename: "Northstar-Primary-Memo.txt",
  generatedAt: "2026-07-10T12:00:00.000Z",
  rubricVersion: "source-pack-1.0",
  summary: {
    "Verified by source": 1,
    "Partially verified": 1,
    "Source conflicts with claim": 1,
    "Evidence not provided": 1,
    "Not independently verifiable": 1,
  },
  claims: [
    {
      id: "C1",
      claimText: "The pilot reduced median intake time by 32% across two clinics.",
      claimType: "Quantified benefit",
      sourceSentence:
        "The twelve-week pilot reduced median patient intake time by 32% across the Pine Street and Harbor clinics.",
      status: "Verified by source",
      citations: [
        {
          sourceId: "source-1",
          chunkId: "source-1:document:0",
          filename: "Exhibit-A-Pilot-Metrics.txt",
          sectionId: "document",
          quote:
            "The median patient intake time fell from 18.4 minutes to 12.5 minutes across the Pine Street and Harbor clinics, a 32% reduction.",
          exactMatchVerified: true,
        },
      ],
      retrievalAttempts: [verifiedAttempt],
      judgeExplanation:
        "The exhibit directly states the same 32% reduction, names both clinics, and supplies the underlying before-and-after medians.",
    },
    {
      id: "C2",
      claimText: "Training reached 95% of clinic staff.",
      claimType: "Fact assertion",
      sourceSentence:
        "The training program reached 95% of clinic staff before the pilot began.",
      status: "Partially verified",
      citations: [
        {
          sourceId: "source-2",
          chunkId: "source-2:row-2:0",
          filename: "Exhibit-B-Training-Roster.csv",
          sectionId: "row-2",
          quote: "Training completion,frontline intake staff,76,80,95%",
          exactMatchVerified: true,
        },
      ],
      retrievalAttempts: [
        {
          attempt: 1,
          strategy: "semantic",
          query: "training completion 95 percent clinic staff",
          candidateChunkIds: ["source-2:row-2:0"],
          scores: [0.8812],
          reason: "The roster supports the percentage for a narrower employee group.",
          evidenceSufficient: false,
          latencyMs: 544,
        },
        {
          attempt: 2,
          strategy: "query_expansion",
          query: "training completion roster all clinic roles",
          alternateTerms: ["workforce", "training roster"],
          targetFileNames: ["Exhibit-B-Training-Roster.csv"],
          candidateChunkIds: ["source-2:row-2:0"],
          scores: [0.8567],
          reason: "The expanded search found no roster covering non-intake clinic roles.",
          evidenceSufficient: true,
          latencyMs: 501,
        },
      ],
      judgeExplanation:
        "The 95% figure is documented for 80 frontline intake staff, but the memo's broader 'clinic staff' population is undefined and not fully represented.",
      evidenceRequest:
        "Provide the dated, person-level completion roster for every clinic role included in the memo's 'clinic staff' population and define who was required to train before launch.",
    },
    {
      id: "C3",
      claimText: "The production license will cost $180,000 per year.",
      claimType: "Fact assertion",
      sourceSentence: "The proposed production license will cost $180,000 per year.",
      status: "Source conflicts with claim",
      citations: [
        {
          sourceId: "source-3",
          chunkId: "source-3:document:0",
          filename: "Exhibit-C-Vendor-Proposal.txt",
          sectionId: "document",
          quote:
            "The annual production subscription is $240,000 for two clinics and includes standard support.",
          exactMatchVerified: true,
        },
      ],
      retrievalAttempts: [
        {
          attempt: 1,
          strategy: "semantic",
          query: "annual production license subscription price",
          targetFileNames: ["Exhibit-C-Vendor-Proposal.txt"],
          candidateChunkIds: ["source-3:document:0"],
          scores: [0.9341],
          reason: "The current vendor proposal states a different annual price.",
          evidenceSufficient: true,
          latencyMs: 472,
        },
      ],
      judgeExplanation:
        "The memo states $180,000, while the dated vendor proposal states $240,000 for the same two-clinic production scope.",
      evidenceRequest:
        "Provide the signed order form or current vendor amendment that establishes the authoritative annual price and reconciles it with proposal version 3.2.",
    },
    {
      id: "C4",
      claimText: "The vendor completed a recent independent HIPAA penetration test.",
      claimType: "Fact assertion",
      sourceSentence:
        "The vendor completed an independent HIPAA penetration test within the last twelve months and resolved every high-severity finding.",
      status: "Evidence not provided",
      citations: [],
      retrievalAttempts: [
        {
          attempt: 1,
          strategy: "semantic",
          query: "independent HIPAA penetration test high severity findings",
          candidateChunkIds: ["source-3:document:0"],
          scores: [0.7419],
          reason: "The proposal mentions security documentation but contains no penetration-test report.",
          evidenceSufficient: false,
          latencyMs: 508,
        },
        {
          attempt: 2,
          strategy: "query_expansion",
          query: "security assessment pentest remediation report date",
          alternateTerms: ["pentest", "security assessment", "remediation"],
          candidateChunkIds: ["source-3:document:0"],
          scores: [0.7033],
          reason: "Alternate terminology found no test result or remediation record.",
          evidenceSufficient: false,
          latencyMs: 493,
        },
        {
          attempt: 3,
          strategy: "targeted_source",
          query: "penetration test report resolved high-severity findings",
          alternateTerms: ["pentest report", "findings closure"],
          targetFileNames: ["Exhibit-C-Vendor-Proposal.txt"],
          targetSourceIds: ["source-3"],
          candidateChunkIds: ["source-3:document:0"],
          scores: [0.6814],
          reason: "The retry cap was reached without the claimed report.",
          evidenceSufficient: false,
          latencyMs: 467,
        },
      ],
      judgeExplanation:
        "The pack contains a SOC 2 reference but no independent penetration-test report, test date, findings, or remediation evidence.",
      evidenceRequest:
        "Provide the independent penetration-test executive report dated within the last twelve months plus the finding-remediation closure log.",
    },
    {
      id: "C5",
      claimText: "Expansion is the most prudent path forward.",
      claimType: "Opinion",
      sourceSentence:
        "Given these results, expanding the pilot is the most prudent path forward for the network.",
      status: "Not independently verifiable",
      citations: [],
      retrievalAttempts: [
        {
          attempt: 1,
          strategy: "semantic",
          query: "most prudent path forward expansion decision",
          candidateChunkIds: ["source-1:document:0", "source-3:document:0"],
          scores: [0.6122, 0.5981],
          reason: "The statement is a recommendation requiring decision criteria, not a testable factual assertion.",
          evidenceSufficient: false,
          latencyMs: 418,
        },
      ],
      judgeExplanation:
        "Whether expansion is 'most prudent' depends on risk tolerance, alternatives, and approval criteria that are not objective facts in the packet.",
      evidenceRequest:
        "Provide the decision rubric, scored alternatives, risk thresholds, and accountable approver criteria that define what 'most prudent' means.",
    },
  ],
  metrics: {
    inputTokens: 12_480,
    outputTokens: 2_360,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 14_840,
    embeddingCalls: 9,
    embeddingTexts: 11,
    anthropicCalls: 18,
    latencyMs: 22_640,
    embeddingLatencyMs: 6_870,
    anthropicLatencyMs: 14_672,
    estimatedCostUsd: 0.07284,
    anthropicCostUsd: 0.07284,
    embeddingCostUsd: 0,
    retrievalRetryCount: 3,
  },
  verifierStats: { checked: 3, passed: 3, dropped: 0 },
  warnings: [
    "Synthetic precomputed fixture. Metrics illustrate the fields emitted by a live run and are not billing evidence.",
  ],
};
