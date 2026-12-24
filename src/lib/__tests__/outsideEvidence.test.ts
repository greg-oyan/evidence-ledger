import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../../app/api/outside-evidence/route";
import { OUTSIDE_NOT_FOUND, verifyFetchedLeads, wikiSearchUrl } from "../outsideEvidence";

const passage = "Synthetic fixture passage: the first route is open to public foot traffic.";
const input = { query: { pages: [
  { pageid: 123, title: "Synthetic article", ns: 0, extract: passage,
    links: [{ title: "Synthetic linked article", ns: 0 }, { title: "Talk page", ns: 1 }] },
  { pageid: 456, title: "Search snippet only", ns: 0, snippet: "This unverified snippet may never be a citation." },
] } };

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("outside evidence", () => {
  it("displays only verbatim fetched extracts, not search snippets, with checked Wikipedia links", () => {
    expect(verifyFetchedLeads(input)).toEqual([{
      title: "Synthetic article", url: "https://en.wikipedia.org/?curid=123", passage, links: ["Synthetic linked article"],
    }]);
    expect(verifyFetchedLeads({ query: { pages: [{ ns: 0, title: "Missing article" }] } })).toEqual([]);
    expect(OUTSIDE_NOT_FOUND).toBe("not found in these searches");
    expect(OUTSIDE_NOT_FOUND).not.toMatch(/nobody has studied this/i);
  });

  it("is off by default and performs no external fetch without a deployment flag", async () => {
    vi.stubEnv("EVIDENCE_LEDGER_OUTSIDE_EVIDENCE", undefined);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await GET().json()).toEqual({ enabled: false });
    expect((await POST(request({ query: "walkway" }))).status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("limits opt-in searches to a fixed provider and distinguishes failures from absence", async () => {
    vi.stubEnv("EVIDENCE_LEDGER_OUTSIDE_EVIDENCE", "1");
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(input))
      .mockResolvedValueOnce(Response.json({ error: { code: "unavailable" } }));
    vi.stubGlobal("fetch", fetch);
    const result = await POST(request({ query: "walkway" }));
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ leads: verifyFetchedLeads(input) });
    expect(fetch).toHaveBeenCalledWith(wikiSearchUrl({ query: "walkway" }), expect.objectContaining({ redirect: "error" }));
    expect(wikiSearchUrl({ title: "https://other.example/" }).origin).toBe("https://en.wikipedia.org");
    expect((await POST(request({ title: "Linked article" }))).status).toBe(502);
    expect((await POST(request({ query: "walkway", document: "do not send" }))).status).toBe(400);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

function request(body: unknown) {
  return new Request("http://localhost/api/outside-evidence", { method: "POST", body: JSON.stringify(body) });
}
