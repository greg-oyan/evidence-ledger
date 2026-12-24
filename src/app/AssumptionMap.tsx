import { useId, useMemo, useState } from "react";
import { downstreamClaims, suggestDependencies, type ClaimDependency } from "@/lib/assumptionMap";
import type { LedgerClaim } from "@/lib/schemas";

const control = "rounded border border-border-subtle bg-background px-2 py-1.5 text-sm";

export default function AssumptionMap({ claims, document }: { claims: LedgerClaim[]; document: string }) {
  const arrowId = useId();
  const suggestions = useMemo(() => suggestDependencies(claims, document), [claims, document]);
  const [overrides, setOverrides] = useState<ClaimDependency[] | null>(null);
  const [selected, setSelected] = useState("");
  const [dependent, setDependent] = useState("");
  const edges = overrides ?? suggestions;
  const affected = downstreamClaims(edges, selected);
  const indices = new Map(claims.map((claim, index) => [claim.id, index]));
  const columns = 5;
  const position = (index: number) => [37 + index % columns * 67, 35 + Math.floor(index / columns) * 67];
  const label = (claim: LedgerClaim, index: number) => `#${index + 1} ${claim.text}`;

  return (
    <details className="mt-6 rounded-lg border border-border-subtle bg-surface p-4">
      <summary className="cursor-pointer text-sm font-semibold text-primary">Assumption map</summary>
      <div className="mt-3 space-y-3 text-sm">
        <p className="text-muted">Arrows run from a premise to a claim that relies on it. Suggested links come from verified cross-references, not proven dependencies. Review the links before relying on the result.</p>
        {!document && <p className="text-muted">The original document is not in this tab. Add links manually.</p>}
        {!claims.length ? <p>No audited claims to map.</p> : <>
          <svg aria-hidden="true" viewBox={`0 0 342 ${Math.ceil(claims.length / columns) * 67}`} className="mx-auto w-full max-w-md rounded bg-background text-muted">
            <defs>
              <marker id={arrowId} markerWidth="7" markerHeight="7" refX="7" refY="3.5" orient="auto">
                <path d="M0 0 L7 3.5 L0 7 Z" fill="currentColor" />
              </marker>
            </defs>
            {edges.map(({ premise, dependent: to }) => {
              const [x1, y1] = position(indices.get(premise)!);
              const [x2, y2] = position(indices.get(to)!);
              const length = Math.hypot(x2 - x1, y2 - y1);
              const dx = (x2 - x1) / length;
              const dy = (y2 - y1) / length;
              return <path key={`${premise}-${to}`} d={`M${x1 + 18 * dx},${y1 + 18 * dy} Q${(x1 + x2) / 2 - 16 * dy},${(y1 + y2) / 2 + 16 * dx} ${x2 - 20 * dx},${y2 - 20 * dy}`} stroke="currentColor" fill="none" markerEnd={`url(#${arrowId})`} />;
            })}
            {claims.map((claim, index) => {
              const [x, y] = position(index);
              return <g key={claim.id} transform={`translate(${x} ${y})`} className={claim.id === selected ? "text-primary" : affected.has(claim.id) ? "text-accent" : ""}>
                <circle r="17" stroke="currentColor" strokeWidth={claim.id === selected || affected.has(claim.id) ? 3 : 1} className="fill-background" />
                <text textAnchor="middle" dominantBaseline="central" fill="currentColor" fontSize="12">{index + 1}</text>
              </g>;
            })}
          </svg>
          <label className="block">
            If this claim is wrong
            <select className={`mt-1 block w-full ${control}`} value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Select a premise</option>
              {claims.map((claim, index) => <option key={claim.id} value={claim.id}>{label(claim, index)}</option>)}
            </select>
          </label>
          {selected && <div aria-live="polite">
            <p className="font-semibold">{affected.size ? `${affected.size} downstream claim${affected.size === 1 ? "" : "s"} to revisit` : "No downstream claims in this map"}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {claims.map((claim, index) => affected.has(claim.id) && <li key={claim.id}>{label(claim, index)}</li>)}
            </ul>
          </div>}
          {selected && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault();
            if (dependent && selected !== dependent && !edges.some((edge) => edge.premise === selected && edge.dependent === dependent)) {
              setOverrides([...edges, { premise: selected, dependent }]);
              setDependent("");
            }
          }}>
            <label className="block min-w-0 flex-1">
              Add a dependent claim
              <select className={`mt-1 block w-full ${control}`} value={dependent} onChange={(event) => setDependent(event.target.value)}>
                <option value="">Select a dependent claim</option>
                {claims.map((claim, index) => <option key={claim.id} value={claim.id} disabled={claim.id === selected ||
                  edges.some((edge) => edge.premise === selected && edge.dependent === claim.id)}>{label(claim, index)}</option>)}
              </select>
            </label>
            <button className={control} disabled={!dependent || dependent === selected}>Add link</button>
          </form>}
          <h3 className="font-semibold">Dependency links</h3>
          {!edges.length && <p className="text-muted">No links yet. Select a premise to add a link.</p>}
          <ul className="space-y-2">
            {edges.map((edge) => {
              const from = indices.get(edge.premise)!;
              const to = indices.get(edge.dependent)!;
              return <li key={`${from}-${to}`} className="break-words">
                {label(claims[from], from)} → {label(claims[to], to)}{" "}
                <button className="text-primary underline" type="button" aria-label={`Remove link from claim ${from + 1} to claim ${to + 1}`}
                  onClick={() => setOverrides(edges.filter((link) => link !== edge))}>Remove</button>
              </li>;
            })}
          </ul>
        </>}
      </div>
    </details>
  );
}
