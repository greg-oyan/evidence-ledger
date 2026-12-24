"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { LedgerClaim } from "@/lib/schemas";
import { findCitationInSegments, type CitationLocation, type SourceSegment } from "@/lib/sourceSegments";
import { normalizeForMatch } from "@/lib/verifier";

export type AuditSource = { text: string; segments: SourceSegment[] };
type CitationRole = "Source sentence" | "Supporting passage" | "Contradiction";
type VerifiedSource = { number: number; text: string; locations: CitationLocation[] };
type ClaimCitation = { source: VerifiedSource; roles: CitationRole[] };
type ViewCitation = (locations: CitationLocation[]) => void;

function locateCitation(text: string, source: AuditSource): CitationLocation[] {
  const match = findCitationInSegments(text, source.segments);
  if (match) return [match];
  const wholeDocument: SourceSegment = {
    id: "document", kind: "paragraph", label: "Document", text: source.text,
    startOffset: 0, endOffset: source.text.length,
  };
  const spanning = findCitationInSegments(text, [wholeDocument]);
  if (!spanning) return [];
  return source.segments.flatMap((segment) => {
    const start = Math.max(spanning.matchStart, segment.startOffset);
    const end = Math.min(spanning.matchEnd, segment.endOffset);
    return start < end ? [{ segment, matchStart: start - segment.startOffset, matchEnd: end - segment.startOffset }] : [];
  });
}

export function buildCitationIndex(claims: LedgerClaim[], source: AuditSource | null) {
  const sources: VerifiedSource[] = [];
  const byText = new Map<string, VerifiedSource | undefined>();
  const byMatch = new Map<string, VerifiedSource>();
  const byClaim = new Map<string, ClaimCitation[]>();
  for (const claim of claims) {
    const passages: [string, CitationRole][] = [[claim.sourceSentence, "Source sentence"]];
    for (const text of claim.supportPassages) passages.push([text, "Supporting passage"]);
    if (claim.contradiction) {
      passages.push([claim.contradiction.passageA, "Contradiction"], [claim.contradiction.passageB, "Contradiction"]);
    }
    const citations = new Map<number, ClaimCitation>();
    for (const [text, role] of passages) {
      if (!byText.has(text)) {
        const key = normalizeForMatch(text);
        let verified = byMatch.get(key);
        if (!verified && key) {
          // A resumed report without the original document contains server-verified excerpts only.
          const locations = source ? locateCitation(text, source) : [{
            segment: { id: "excerpt", kind: "paragraph" as const, label: "Verified excerpt", text, startOffset: 0, endOffset: text.length },
            matchStart: 0, matchEnd: text.length,
          }];
          if (locations.length) {
            const first = locations[0];
            const last = locations[locations.length - 1];
            const verbatim = source ? source.text.slice(
              first.segment.startOffset + first.matchStart, last.segment.startOffset + last.matchEnd,
            ) : text;
            verified = { number: sources.length + 1, text: verbatim, locations };
            sources.push(verified);
            byMatch.set(key, verified);
          }
        }
        byText.set(text, verified);
      }
      const verified = byText.get(text);
      if (!verified) continue;
      const existing = citations.get(verified.number);
      if (!existing) citations.set(verified.number, { source: verified, roles: [role] });
      else if (!existing.roles.includes(role)) existing.roles.push(role);
    }
    byClaim.set(claim.id, [...citations.values()]);
  }
  return { sources, byText, byClaim };
}

function SourcePassage({ source, onView }: { source: VerifiedSource; onView: ViewCitation }) {
  const location = source.locations.map(({ segment }) => segment.label).join(" · ");
  return (
    <>
      <p className="text-sm text-muted">{location}</p>
      <blockquote className="my-2 whitespace-pre-wrap break-words border-l-2 border-primary/60 pl-3 text-sm">“{source.text}”</blockquote>
      <button type="button" className="min-h-[44px] text-sm font-semibold text-primary underline underline-offset-4" onClick={() => onView(source.locations)}>
        Open in Source Viewer
      </button>
    </>
  );
}

export function CitationMarkers({ citations, onView }: { citations: ClaimCitation[]; onView: ViewCitation }) {
  const [active, setActive] = useState<{ number: number; pinned: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLElement>(null);
  const cardId = useId();
  const headingId = useId();
  const selected = citations.find(({ source }) => source.number === active?.number);

  useEffect(() => {
    if (!active) return;
    if (active.pinned) panel.current?.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      if (panel.current?.contains(document.activeElement)) trigger.current?.focus();
      setActive(null);
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active]);

  if (!citations.length) return null;
  return (
    <div
      className="relative mt-1"
      onPointerLeave={() => {
        if (!active?.pinned && !panel.current?.contains(document.activeElement)) setActive(null);
      }}
    >
      <div className="flex flex-wrap gap-1">
        {citations.map(({ source, roles }) => (
          <button
            key={source.number}
            type="button"
            className="min-h-8 min-w-8 rounded border border-primary/40 px-1 text-xs font-semibold text-primary hover:bg-primary/15 aria-expanded:bg-primary/15"
            aria-label={`Citation ${source.number}: ${roles.join(", ")}`}
            aria-controls={active?.number === source.number ? cardId : undefined}
            aria-expanded={active?.number === source.number}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse" && !active?.pinned) {
                trigger.current = event.currentTarget;
                setActive({ number: source.number, pinned: false });
              }
            }}
            onClick={(event) => {
              event.stopPropagation();
              trigger.current = event.currentTarget;
              setActive(active?.number === source.number && active.pinned ? null : { number: source.number, pinned: true });
            }}
          >
            [{source.number}]
          </button>
        ))}
      </div>
      {selected && (
        <section
          id={cardId}
          ref={panel}
          aria-labelledby={headingId}
          tabIndex={-1}
          onClick={(event) => event.stopPropagation()}
          className="rounded-lg border border-primary/50 bg-surface-raised p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 id={headingId} className="text-sm font-semibold">Source Card · [{selected.source.number}]</h3>
            <button type="button" className="min-h-[44px] text-sm text-muted hover:text-foreground" onClick={() => {
              trigger.current?.focus();
              setActive(null);
            }}>Close</button>
          </div>
          <p className="text-sm font-medium">{selected.roles.join(" · ")}</p>
          <SourcePassage source={selected.source} onView={onView} />
        </section>
      )}
    </div>
  );
}

export function VerifiedSourceList({ sources, onView }: { sources: VerifiedSource[]; onView: ViewCitation }) {
  return (
    <details className="mt-4 rounded-lg border border-border-subtle bg-surface p-3">
      <summary className="cursor-pointer rounded px-2 py-3 text-sm font-semibold">All verified sources ({sources.length})</summary>
      {sources.length ? (
        <ol className="divide-y divide-border-subtle px-2">
          {sources.map((source) => (
            <li key={source.number} className="py-2">
              <p className="text-sm font-semibold text-primary">[{source.number}]</p>
              <SourcePassage source={source} onView={onView} />
            </li>
          ))}
        </ol>
      ) : <p className="px-2 pb-2 text-sm text-muted">There are no verified passages to show.</p>}
    </details>
  );
}

export function CitationQuote({ citation, onView, className }: {
  citation: VerifiedSource | undefined;
  onView: ViewCitation;
  className: string;
}) {
  if (!citation) return null;
  return (
    <blockquote className={className}>
      <button type="button" aria-label={`View citation in source: ${citation.text}`}
        onClick={() => onView(citation.locations)} className="whitespace-pre-wrap text-left underline decoration-dotted underline-offset-4">
        “{citation.text}”
      </button>
    </blockquote>
  );
}
