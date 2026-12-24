import { OutsideQuerySchema, verifyFetchedLeads, wikiSearchUrl } from "../../../lib/outsideEvidence";

const noStore = { "Cache-Control": "no-store" };
const enabled = () => process.env.EVIDENCE_LEDGER_OUTSIDE_EVIDENCE === "1";

export function GET() {
  return Response.json({ enabled: enabled() }, { headers: noStore });
}

export async function POST(request: Request) {
  if (!enabled()) return Response.json({ error: "Outside evidence is not enabled on this deployment." }, { status: 503, headers: noStore });
  const input = await limitedText(request, 4096).then((body) => JSON.parse(body) as unknown).catch(() => null);
  const query = OutsideQuerySchema.safeParse(input);
  if (!query.success) return Response.json({ error: "Enter public search terms or select a linked article." }, { status: 400, headers: noStore });
  try {
    const response = await fetch(wikiSearchUrl(query.data), {
      cache: "no-store", redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      headers: { "User-Agent": "EvidenceLedger/1.0 (https://github.com/greg-oyan/evidence-ledger)", Accept: "application/json" },
    });
    if (!response.ok) throw new Error("Outside evidence provider unavailable.");
    const leads = verifyFetchedLeads(JSON.parse(await limitedText(response, 120_000)));
    return Response.json({ leads }, { headers: noStore });
  } catch {
    return Response.json({ error: "Could not complete the outside search. Try again when online." }, { status: 502, headers: noStore });
  }
}

async function limitedText(message: Request | Response, limit: number): Promise<string> {
  const stream = message.body?.getReader();
  if (!stream) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { value, done } = await stream.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > limit) {
      void stream.cancel();
      throw new Error("Response exceeded the evidence search limit.");
    }
    text += decoder.decode(value, { stream: true });
  }
}
