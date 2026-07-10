import type { NextRequest } from "next/server";
import { SOURCE_PACK_LIMITS } from "./limits";
import { parseSourcePack } from "./parser";
import type { ParsedSourcePack, SourceFileLike } from "./types";

// Keeps multipart uploads below Vercel's 4.5 MiB Function request limit while
// allowing a 3 MiB source pack, a 60K-character memo, and multipart overhead.
export const MAX_SOURCE_PACK_REQUEST_BYTES =
  SOURCE_PACK_LIMITS.maxTotalSourceBytes + 512 * 1024;

export class SourcePackRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourcePackRequestError";
  }
}

function assertContentLength(request: NextRequest): void {
  const rawLength = request.headers.get("content-length");
  if (!rawLength) return;
  const length = Number(rawLength);
  if (Number.isFinite(length) && length > MAX_SOURCE_PACK_REQUEST_BYTES) {
    throw new SourcePackRequestError(
      `The upload exceeds the ${(MAX_SOURCE_PACK_REQUEST_BYTES / (1024 * 1024)).toFixed(1)} MiB request limit.`,
    );
  }
}

function isFileLike(value: FormDataEntryValue): value is File & SourceFileLike {
  return (
    typeof value !== "string" &&
    typeof value.name === "string" &&
    typeof value.size === "number" &&
    typeof value.arrayBuffer === "function"
  );
}

export interface ParsedSourcePackRequest {
  pack: ParsedSourcePack;
  checkoutSessionId?: string;
}

export async function parseSourcePackRequest(
  request: NextRequest,
  options: { requireCheckoutSession?: boolean } = {},
): Promise<ParsedSourcePackRequest> {
  assertContentLength(request);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new SourcePackRequestError("Request body must be valid multipart form data.");
  }

  const primaryMemo = form.get("primaryMemo");
  if (typeof primaryMemo !== "string" || primaryMemo.trim().length === 0) {
    throw new SourcePackRequestError("A non-empty primary memo is required.");
  }

  const sourceEntries = form.getAll("sources");
  if (sourceEntries.length === 0 || !sourceEntries.every(isFileLike)) {
    throw new SourcePackRequestError("Add at least one valid supporting source file.");
  }

  const checkoutEntry = form.get("checkoutSessionId");
  const checkoutSessionId = typeof checkoutEntry === "string" ? checkoutEntry.trim() : undefined;
  if (options.requireCheckoutSession && !checkoutSessionId) {
    throw new SourcePackRequestError(
      "Payment is required before source-pack verification can run.",
    );
  }

  const pack = await parseSourcePack(
    {
      filename: "Primary-Memo.txt",
      mimeType: "text/plain",
      text: primaryMemo,
    },
    sourceEntries,
  );
  if (pack.sources.every((source) => source.chunks.length === 0)) {
    throw new SourcePackRequestError("The source pack contains no extractable text.");
  }

  return { pack, checkoutSessionId };
}
