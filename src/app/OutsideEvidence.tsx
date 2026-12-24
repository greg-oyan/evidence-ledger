import { useEffect, useRef, useState } from "react";
import { OUTSIDE_LABELS, OUTSIDE_NOT_FOUND, type OutsideLabel, type OutsideLead } from "@/lib/outsideEvidence";
import type { LedgerClaim } from "@/lib/schemas";

const control = "rounded border border-muted/60 bg-background px-2 py-1.5 text-sm disabled:opacity-60";
type Trail = { claimId: string; query: string; leads: OutsideLead[] };

export default function OutsideEvidence({ claims, offline }: { claims: LedgerClaim[]; offline: boolean }) {
  const [availability, setAvailability] = useState<"unknown" | "checking" | "enabled" | "disabled" | "error">("unknown");
  const [consent, setConsent] = useState(false);
  const [claimId, setClaimId] = useState("");
  const [query, setQuery] = useState("");
  const [trails, setTrails] = useState<Trail[]>([]);
  const [followups, setFollowups] = useState<Record<string, { title: string; leads: OutsideLead[] }>>({});
  const [labels, setLabels] = useState<Record<string, OutsideLabel>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const statusRequest = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); statusRequest.current?.abort(); }, []);

  async function checkAvailability() {
    statusRequest.current?.abort();
    const controller = new AbortController();
    statusRequest.current = controller;
    setAvailability("checking");
    try {
      const response = await fetch("/api/outside-evidence", { signal: controller.signal });
      if (!response.ok) throw new Error();
      const { enabled } = await response.json();
      setAvailability(enabled === true ? "enabled" : "disabled");
    } catch {
      if (!controller.signal.aborted) setAvailability("error");
    }
  }

  async function search(request: { query: string } | { title: string }, from?: string) {
    if (!consent || offline || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/outside-evidence", {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new Error();
      const { leads } = await response.json() as { leads: OutsideLead[] };
      if (controller.signal.aborted) return;
      if ("title" in request && from) setFollowups((previous) => ({ ...previous, [from]: { title: request.title, leads } }));
      if ("query" in request) setTrails((previous) => [
        { claimId, query: request.query, leads },
        ...previous.filter((trail) => trail.claimId === claimId && trail.query !== request.query).slice(0, 7),
        ...previous.filter((trail) => trail.claimId !== claimId),
      ]);
    } catch {
      if (!controller.signal.aborted) setError("Could not complete this search. No conclusion was recorded.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function clearOutsideData() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    setTrails([]);
    setFollowups({});
    setLabels({});
    setQuery("");
    setClaimId("");
    setError("");
  }

  function citation(lead: OutsideLead, key: string) {
    return <>
      <a href={lead.url} target="_blank" rel="noreferrer" className="break-words text-primary underline">{lead.title}</a>
      <blockquote className="my-2 break-words border-l-2 border-border-subtle pl-3">{lead.passage}</blockquote>
      <label className="block">Relationship to the selected claim
        <select className={control + " mt-1 block w-full"} aria-label={"Relationship of " + lead.title + " to the claim"}
          value={labels[key] ?? "related"} onChange={(event) => setLabels({ ...labels, [key]: event.target.value as OutsideLabel })}>
          {OUTSIDE_LABELS.map((label) => <option key={label}>{label}</option>)}
        </select>
      </label>
    </>;
  }

  return (
    <details className="mt-6 rounded-lg border border-border-subtle bg-surface p-4"
      onToggle={(event) => { if (event.currentTarget.open && availability === "unknown") void checkAvailability(); }}>
      <summary className="cursor-pointer text-sm font-semibold text-primary">Outside evidence</summary>
      <div className="mt-3 space-y-3 text-sm">
        <p className="text-muted">Optional English Wikipedia searches provide leads, not a systematic literature review. Only passages matched to fetched article text are displayed. You decide whether a passage supports or contradicts your claim.</p>
        {availability === "checking" && <p role="status">Checking outside search availability…</p>}
        {availability === "disabled" && <p>Outside evidence is off on this deployment.</p>}
        {availability === "error" && <p role="alert">Could not check availability. <button className="text-primary underline" type="button" onClick={() => void checkAvailability()}>Try again</button></p>}
        {offline && <p role="status">Outside searches need an internet connection.</p>}
        {availability === "enabled" && <label className="flex items-start gap-2">
          <input className="mt-1" type="checkbox" checked={consent} onChange={(event) => {
            setConsent(event.target.checked);
            if (!event.target.checked) clearOutsideData();
          }} />
          Allow sending only the search terms and linked article titles I choose to English Wikipedia. Do not enter confidential information.
        </label>}
        {consent && <>
          <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            if (claimId) void search({ query: query.trim() });
          }}>
            <label className="block">Claim to trace
              <select className={control + " mt-1 block w-full"} value={claimId} onChange={(event) => { setClaimId(event.target.value); setError(""); }} disabled={busy}>
                <option value="">Select a claim</option>
                {claims.map((claim) => <option key={claim.id} value={claim.id}>{claim.text}</option>)}
              </select>
            </label>
            <label className="block">Public search terms
              <input className={control + " mt-1 block w-full"} required minLength={3} maxLength={180}
                value={query} onChange={(event) => setQuery(event.target.value)} disabled={busy} />
            </label>
            <button className={control} disabled={!claimId || query.trim().length < 3 || busy || offline}>Search Wikipedia</button>
          </form>
          {busy && <p role="status">Fetching and checking article passages…</p>}
          {error && <p role="alert" className="text-accent">{error}</p>}
          <ol aria-label="Searches for this claim" className="space-y-3">
            {trails.filter((trail) => trail.claimId === claimId).map((trail) => <li key={trail.query} className="rounded border border-border-subtle p-3">
              <h3 className="break-words font-semibold">Search: {trail.query}</h3>
              {!trail.leads.length ? <p>{OUTSIDE_NOT_FOUND}</p> : <ol className="mt-2 space-y-3">
                {trail.leads.map((lead) => {
                  const key = JSON.stringify([claimId, trail.query, lead.url]);
                  const child = followups[key];
                  return <li key={lead.url} className="border-l border-border-subtle pl-3">
                    {citation(lead, key)}
                    {lead.links.length > 0 && <label className="mt-2 block">Follow a link from {lead.title}
                      <select className={control + " mt-1 block w-full"} value={child?.title ?? ""} disabled={offline || busy}
                        onChange={(event) => { if (event.target.value) void search({ title: event.target.value }, key); }}>
                        <option value="">Select a linked article to fetch</option>
                        {lead.links.map((title) => <option key={title}>{title}</option>)}
                      </select>
                    </label>}
                    {child && <ol className="ml-2 mt-2 space-y-2 border-l border-border-subtle pl-3">
                      {child.leads.length ? child.leads.map((next) => <li key={next.url}>{citation(next, key + next.url)}</li>) :
                        <li>{OUTSIDE_NOT_FOUND}</li>}
                    </ol>}
                  </li>;
                })}
              </ol>}
            </li>)}
          </ol>
        </>}
      </div>
    </details>
  );
}
