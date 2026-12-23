import type { LedgerClaim } from "./schemas";
import { normalizeForMatch, verifyCitation } from "./verifier";

export interface ClaimDependency {
  premise: string;
  dependent: string;
}

export function suggestDependencies(claims: readonly LedgerClaim[], document: string): ClaimDependency[] {
  if (!document) return [];
  return claims.flatMap((claim) => {
    if (claim.rubric.supportDirectness !== "direct" || claim.rubric.contradicted) return [];
    const passages = claim.supportPassages.filter((passage) => verifyCitation(passage, document));
    return claims.filter((premise) =>
      premise.id !== claim.id && !premise.rubric.contradicted &&
      normalizeForMatch(premise.sourceSentence) !== normalizeForMatch(claim.sourceSentence) &&
      passages.some((passage) => verifyCitation(premise.sourceSentence, passage) &&
        !verifyCitation(claim.sourceSentence, passage))
    ).map((premise) => ({ premise: premise.id, dependent: claim.id }));
  });
}

export function downstreamClaims(edges: readonly ClaimDependency[], selected: string): Set<string> {
  const outgoing = new Map<string, string[]>();
  for (const { premise, dependent } of edges) {
    const links = outgoing.get(premise) ?? [];
    links.push(dependent);
    outgoing.set(premise, links);
  }
  const visited = new Set([selected]);
  const pending = [selected];
  while (pending.length) {
    for (const id of outgoing.get(pending.pop()!) ?? []) {
      if (visited.has(id)) continue;
      visited.add(id);
      pending.push(id);
    }
  }
  visited.delete(selected);
  return visited;
}
