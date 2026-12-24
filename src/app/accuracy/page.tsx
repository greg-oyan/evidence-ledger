import type { Metadata } from "next";
import Link from "next/link";
import { AccuracyCommands } from "../CommandPalette";
import { readResults, type EvalBatch } from "../../../eval/results";

export const metadata: Metadata = {
  title: "Accuracy | Evidence Ledger",
  description: "Recorded accuracy evaluations and misses for Evidence Ledger.",
};

const section = "space-y-4 border-t border-border-subtle pt-6";
const cell = "px-3 py-2 text-left";
const metricNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function format(value: number | null, formatter: Intl.NumberFormat) {
  return value === null ? "Not measured" : formatter.format(value);
}

function Summary({ batch }: { batch: EvalBatch }) {
  const { summary } = batch;
  const metrics = [
    ["Precision", format(summary.precision, percent)],
    ["Recall", format(summary.recall, percent)],
    ["False flags", summary.falseFlags],
    ["Run-to-run agreement", format(summary.allRunAgreement, percent)],
    ["Pairwise agreement", format(summary.pairwiseAgreement, percent)],
    ["Mean estimated cost / doc run", format(summary.costUsd.mean, usd)],
    ["Docs evaluated", summary.documentsEvaluated],
    ["Completed runs", batch.runs.length],
  ] as const;
  return (
    <>
      <p className="break-words text-sm text-muted">
        {batch.model} · <time dateTime={batch.timestamp}>{date.format(new Date(batch.timestamp))} UTC</time>
      </p>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {metrics.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border-subtle bg-surface p-4">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="mt-1 text-xl font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Misses({ batch, label }: { batch: EvalBatch; label: string }) {
  return (
    <div className="space-y-3">
      <h3 className="break-words font-semibold">{label}</h3>
      {batch.summary.misses.length === 0 ? (
        <p className="text-sm text-muted">0 misses recorded.</p>
      ) : (
        <ul className="space-y-3">
          {batch.summary.misses.map((miss, index) => (
            <li key={index} className="break-words rounded-lg border border-border-subtle bg-surface p-4 text-sm">
              <p className="font-semibold text-accent">
                {miss.kind === "false_flag" ? "False flag" : "Missed unsupported claim"}
              </p>
              <p className="mt-1 text-muted">
                {miss.document} · Run {miss.run} · {miss.keyId}{miss.claimId && ` · Claim ${miss.claimId}`}
              </p>
              <blockquote className="mt-2 border-l-2 border-primary pl-3">“{miss.quote}”</blockquote>
              <p className="mt-2 text-muted">Actual status: {miss.actualStatus}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function AccuracyPage() {
  let results: ReturnType<typeof readResults> = null;
  let unreadable = false;
  try {
    results = readResults();
  } catch {
    unreadable = true;
  }
  const metrics = results?.metrics?.runs.length ? results.metrics : null;
  const comparison = results?.modelComparison?.filter(({ runs }) => runs.length) ?? [];
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 space-y-10 px-5 py-8 sm:px-6 sm:py-10 xl:max-w-6xl">
      <AccuracyCommands />
      <header>
        <Link href="/" className="inline-flex min-h-[44px] items-center rounded text-sm font-semibold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4">
          Back to Evidence Ledger
        </Link>
        <h1 className="mt-6 text-3xl font-semibold leading-tight sm:text-4xl">Accuracy</h1>
        <p className="mt-3 max-w-2xl leading-relaxed text-muted">
          How the seven-pass audit performs against approved answer keys for synthetic evaluation
          documents. These results describe that benchmark, not accuracy on every document.
        </p>
      </header>
      <section className={section} aria-labelledby="evaluation-heading">
        <h2 id="evaluation-heading" className="text-xl font-semibold">Evaluation results</h2>
        {metrics ? (
          <>
            <Summary batch={metrics} />
            <p className="max-w-3xl text-sm text-muted">
              Precision counts flags that match an answer-key entry. Recall counts keyed unsupported
              claims caught, including extraction misses in the denominator. Run-to-run agreement
              checks whether statuses for a claim match across all runs.
            </p>
          </>
        ) : (
          <div className="rounded-lg border border-border-subtle bg-surface p-5">
            <h3 className="font-semibold text-primary">Pending</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {unreadable ? "Recorded evaluation results could not be read." : "Evaluation runs have not been recorded yet."}
              {" "}Run <code className="text-foreground">npm run eval:metrics</code> for local instructions.
            </p>
          </div>
        )}
      </section>
      <section className={section} aria-labelledby="misses-heading">
        <h2 id="misses-heading" className="text-xl font-semibold">Misses &amp; Failure Modes</h2>
        {!metrics && !comparison.length && <p className="text-sm text-muted">Pending evaluation runs.</p>}
        {metrics && <Misses batch={metrics} label="Main evaluation" />}
        {comparison.map((batch) => <Misses key={batch.model} batch={batch} label={batch.model} />)}
      </section>
      <section className={section} aria-labelledby="comparison-heading">
        <h2 id="comparison-heading" className="text-xl font-semibold">Model Comparison</h2>
        {comparison.length === 0 ? (
          <p className="text-sm text-muted">Pending model comparison runs.</p>
        ) : (
          <div tabIndex={0} role="region" aria-label="Model comparison table" className="overflow-x-auto rounded border border-border-subtle focus-visible:outline-2 focus-visible:outline-offset-4">
            <table className="w-full text-sm">
              <caption className="px-3 py-2 text-left text-muted">
                Latest completed batch per model. Check dates and document counts before comparing.
              </caption>
              <thead className="bg-surface">
                <tr>
                  {["Model", "Run date (UTC)", "Docs", "Runs", "Precision", "Recall", "False flags", "Mean cost / doc run", "Mean seconds / doc run"].map((label) => (
                    <th key={label} scope="col" className={cell}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {comparison.map(({ model, timestamp, summary, runs }) => (
                  <tr key={model} className="border-t border-border-subtle">
                    <th scope="row" className={cell}>{model}</th>
                    <td className={cell}>{date.format(new Date(timestamp))}</td>
                    <td className={cell}>{summary.documentsEvaluated}</td>
                    <td className={cell}>{runs.length}</td>
                    <td className={cell}>{format(summary.precision, percent)}</td>
                    <td className={cell}>{format(summary.recall, percent)}</td>
                    <td className={cell}>{summary.falseFlags}</td>
                    <td className={cell}>{format(summary.costUsd.mean, usd)}</td>
                    <td className={cell}>{format(summary.seconds.mean, metricNumber)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
