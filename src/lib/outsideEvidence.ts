import { z } from "zod";
import { verifyCitation } from "./verifier";

export const OUTSIDE_LABELS = ["directly supports", "related", "contradicts"] as const;
export const OUTSIDE_NOT_FOUND = "not found in these searches";
export const OutsideQuerySchema = z.union([
  z.object({ query: z.string().trim().min(3).max(180) }).strict(),
  z.object({ title: z.string().trim().min(1).max(350) }).strict(),
]);
const wikiResponse = z.object({
  query: z.object({ pages: z.array(z.object({
    pageid: z.number().int().positive().optional(),
    title: z.string().min(1).max(350),
    extract: z.string().max(16000).optional(),
    index: z.number().optional(),
    ns: z.number(),
    links: z.array(z.object({ title: z.string().min(1).max(350), ns: z.number() })).max(20).optional(),
  })).max(10).optional() }).optional(),
  error: z.unknown().optional(),
});

export type OutsideLead = { title: string; url: string; passage: string; links: string[] };
export type OutsideLabel = (typeof OUTSIDE_LABELS)[number];

export function wikiSearchUrl(request: z.infer<typeof OutsideQuerySchema>): URL {
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.search = new URLSearchParams({
    action: "query", format: "json", formatversion: "2", prop: "extracts|links", exintro: "1",
    explaintext: "1", exsentences: "5", exlimit: "max", plnamespace: "0", pllimit: "16",
    ...("query" in request ? { generator: "search", gsrsearch: request.query, gsrlimit: "4", gsrnamespace: "0" }
      : { titles: request.title.replaceAll("|", ""), redirects: "1" }),
  }).toString();
  return url;
}

export function verifyFetchedLeads(input: unknown): OutsideLead[] {
  const { query, error } = wikiResponse.parse(input);
  if (error) throw new Error("The outside source returned an error.");
  const pages = [...(query?.pages ?? [])].sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity));
  return pages.flatMap(({ pageid, title, extract, ns, links }) => {
    if (!pageid || ns !== 0 || !extract) return [];
    const paragraph = extract.split(/\r?\n/).find((line) => line.trim().length >= 40)?.trim();
    if (!paragraph) return [];
    const clipped = paragraph.length > 640 ? paragraph.slice(0, 640).replace(/\s+\S*$/, "").trim() : paragraph;
    if (!verifyCitation(clipped, extract)) return [];
    return [{ title, url: "https://en.wikipedia.org/?curid=" + pageid, passage: clipped,
      links: [...new Set(links?.filter((link) => link.ns === 0 && link.title !== title).map((link) => link.title))] }];
  });
}
