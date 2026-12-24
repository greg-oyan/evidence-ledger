import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import type { LedgerClaim } from "../src/lib/schemas";
import { normalizeForMatch } from "../src/lib/verifier";

export const KeySchema = z.object({
  status: z.enum(["approved", "pending_greg_approval"]).default("approved"),
  description: z.string().optional(),
  supported: z.array(z.object({ id: z.string(), quote: z.string().min(1) })),
  unsupported: z.array(z.object({ id: z.string(), quote: z.string().min(1) })),
  contradictions: z.array(
    z.object({ id: z.string(), quoteA: z.string().min(1), quoteB: z.string().min(1) }),
  ),
});

export type EvalKey = z.infer<typeof KeySchema>;
export type EvalDocument = { name: string; document: string; key: EvalKey };

export function loadEnvLocal(): void {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
}

export function loadCorpus(root: string, includeDrafts = false) {
  const docsDir = join(root, "docs");
  const keysDir = join(root, "keys");
  if (!existsSync(docsDir) || !existsSync(keysDir)) {
    throw new Error(`Expected ${docsDir} and ${keysDir} to exist.`);
  }
  const documents: EvalDocument[] = [];
  const errors: string[] = [];
  const files = readdirSync(docsDir).filter((file) => file.endsWith(".txt")).sort();
  if (!files.length) throw new Error(`No .txt documents found in ${docsDir}.`);
  for (const file of files) {
    const name = basename(file, ".txt");
    const keyPath = join(keysDir, `${name}.json`);
    if (!existsSync(keyPath)) {
      errors.push(`Missing answer key: ${keyPath}`);
      continue;
    }
    const key = KeySchema.parse(JSON.parse(readFileSync(keyPath, "utf8").replace(/^\uFEFF/, "")));
    if (key.status === "pending_greg_approval" && !includeDrafts) continue;
    documents.push({ name, document: readFileSync(join(docsDir, file), "utf8"), key });
  }
  return { documents, errors };
}

export function matchClaims<T extends Pick<LedgerClaim, "sourceSentence">>(
  quote: string,
  claims: readonly T[],
): T[] {
  const q = normalizeForMatch(quote);
  if (!q) return [];
  return claims.filter((claim) => {
    const s = normalizeForMatch(claim.sourceSentence);
    return s.length > 0 && (s.includes(q) || q.includes(s));
  });
}
