import { MAX_DOCUMENT_CHARS } from "./config";
import { assertAuditPreflight, PipelineError } from "./pipeline";

type AuditInput = { document: string; checkoutSessionId: string };
export type AuditRequestFailure = { ok: false; status: number; message: string; canRetryPayment?: boolean };

export async function readPaidAuditRequest(request: Request): Promise<{ ok: true; input: AuditInput } | AuditRequestFailure> {
  let body: { document?: unknown; checkoutSessionId?: unknown } | null;
  try {
    body = await request.json();
  } catch {
    return { ok: false, status: 400, message: "Request body must be valid JSON." };
  }
  if (typeof body?.document !== "string") {
    return { ok: false, status: 400, message: 'Request body must be {"document": string, "checkoutSessionId": string}.' };
  }
  const { document, checkoutSessionId } = body;
  if (!document.trim()) return { ok: false, status: 400, message: "Document is empty." };
  if (document.length > MAX_DOCUMENT_CHARS) {
    return {
      ok: false, status: 400,
      message: `This document is ${document.length.toLocaleString()} characters; the limit is ${MAX_DOCUMENT_CHARS.toLocaleString()}. Please shorten it and try again.`,
    };
  }
  if (typeof checkoutSessionId !== "string" || checkoutSessionId.length === 0) {
    return { ok: false, status: 402, message: "Payment is required before an audit can run. Please complete checkout first.", canRetryPayment: false };
  }
  try {
    assertAuditPreflight(document);
  } catch (error) {
    return {
      ok: false, status: 400, canRetryPayment: false,
      message: error instanceof PipelineError
        ? `${error.message} No audit was started and this payment was not consumed.`
        : "This document could not be checked against the audit budget.",
    };
  }
  return { ok: true, input: { document, checkoutSessionId } };
}
