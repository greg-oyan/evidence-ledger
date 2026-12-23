import { auditJobs, publicAuditJob } from "../../../../lib/jobs";

export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store" };
type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  const { id } = await context.params;
  const job = auditJobs.getJob(id);
  return job
    ? Response.json(publicAuditJob(job), { headers })
    : Response.json({ message: "This background audit was not found or expired." }, { status: 404, headers });
}

export async function DELETE(_request: Request, context: Context) {
  const { id } = await context.params;
  auditJobs.deleteJob(id);
  return new Response(null, { status: 204, headers });
}
