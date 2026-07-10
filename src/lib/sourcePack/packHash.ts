import { createHash, type Hash } from "node:crypto";

import type { InMemoryBinary } from "./types";

export interface HashablePrimaryMemo {
  filename: string;
  mimeType?: string;
  text: string;
}

export interface HashableSourceFile {
  filename: string;
  mimeType?: string;
  bytes: InMemoryBinary;
}

function bytesFrom(data: InMemoryBinary): Uint8Array {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function normalizeFilename(filename: string): string {
  return filename.normalize("NFC");
}

function normalizeMimeType(mimeType: string | undefined): string {
  return (mimeType ?? "").split(";", 1)[0].trim().toLowerCase();
}

/** Add an unambiguous length-prefixed field to the running hash. */
function addField(hash: Hash, label: string, value: Uint8Array | string): void {
  const valueBytes =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  hash.update(`${label}:${valueBytes.byteLength}:`);
  hash.update(valueBytes);
  hash.update("\n");
}

/**
 * Produce an order-independent SHA-256 binding for a memo and its source pack.
 * The digest binds canonical filenames/media types and the original bytes, while
 * never serializing source contents into logs or error messages.
 */
export function computeSourcePackHash(
  primaryMemo: HashablePrimaryMemo,
  sources: readonly HashableSourceFile[],
): string {
  const hash = createHash("sha256");
  addField(hash, "domain", "evidence-ledger/source-pack/v1");
  addField(hash, "memo-filename", normalizeFilename(primaryMemo.filename));
  addField(hash, "memo-mime", normalizeMimeType(primaryMemo.mimeType));
  addField(hash, "memo-text", primaryMemo.text);

  const canonicalSources = sources
    .map((source) => {
      const sourceBytes = bytesFrom(source.bytes);
      return {
        filename: normalizeFilename(source.filename),
        mimeType: normalizeMimeType(source.mimeType),
        bytes: sourceBytes,
        byteDigest: createHash("sha256").update(sourceBytes).digest("hex"),
      };
    })
    .sort((left, right) => {
      const byName = left.filename.localeCompare(right.filename, "en");
      if (byName !== 0) return byName;
      const byMime = left.mimeType.localeCompare(right.mimeType, "en");
      if (byMime !== 0) return byMime;
      return left.byteDigest.localeCompare(right.byteDigest, "en");
    });

  addField(hash, "source-count", String(canonicalSources.length));
  canonicalSources.forEach((source, index) => {
    addField(hash, `source-${index}-filename`, source.filename);
    addField(hash, `source-${index}-mime`, source.mimeType);
    addField(hash, `source-${index}-bytes`, source.bytes);
  });

  return hash.digest("hex");
}
