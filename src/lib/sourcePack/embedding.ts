import { InferenceClient, type FeatureExtractionOutput } from "@huggingface/inference";
import {
  EMBEDDING_BATCH_SIZE,
  EMBEDDING_MODEL,
  EMBEDDING_PROVIDER,
} from "../config";

export interface EmbeddingUsage {
  calls: number;
  texts: number;
  estimatedTokens: number;
  latencyMs: number;
}

export class EmbeddingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingError";
  }
}

function isVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  );
}

function meanPool(tokenVectors: number[][]): number[] {
  const dimension = tokenVectors[0]?.length ?? 0;
  if (dimension < 1 || tokenVectors.some((vector) => vector.length !== dimension)) {
    throw new EmbeddingError("The embedding service returned inconsistent vector dimensions.");
  }
  const pooled = Array<number>(dimension).fill(0);
  for (const vector of tokenVectors) {
    for (let index = 0; index < dimension; index += 1) pooled[index] += vector[index];
  }
  return pooled.map((value) => value / tokenVectors.length);
}

function normalizeVector(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude === 0) {
    throw new EmbeddingError("The embedding service returned an empty vector.");
  }
  return vector.map((value) => value / magnitude);
}

/** Normalize the provider's documented union into one sentence vector per input. */
export function normalizeEmbeddingOutput(
  output: FeatureExtractionOutput,
  expectedCount: number,
): number[][] {
  const unknownOutput: unknown = output;
  if (expectedCount === 1 && isVector(unknownOutput)) {
    return [normalizeVector(unknownOutput)];
  }
  if (!Array.isArray(unknownOutput) || unknownOutput.length !== expectedCount) {
    throw new EmbeddingError("The embedding service returned an unexpected batch size.");
  }

  return unknownOutput.map((entry) => {
    if (isVector(entry)) return normalizeVector(entry);
    if (Array.isArray(entry) && entry.length > 0 && entry.every(isVector)) {
      return normalizeVector(meanPool(entry));
    }
    throw new EmbeddingError("The embedding service returned an invalid vector.");
  });
}

export class HostedEmbeddingClient {
  private readonly client: InferenceClient;
  readonly usage: EmbeddingUsage = {
    calls: 0,
    texts: 0,
    estimatedTokens: 0,
    latencyMs: 0,
  };

  constructor(token = process.env.HF_TOKEN ?? process.env.HUGGING_FACE_API_KEY) {
    if (!token) {
      throw new EmbeddingError(
        "The source-pack retrieval service is not configured on this server.",
      );
    }
    this.client = new InferenceClient(token);
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (texts.some((text) => text.trim().length === 0)) {
      throw new EmbeddingError("Blank text cannot be embedded.");
    }

    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += EMBEDDING_BATCH_SIZE) {
      const batch = texts.slice(offset, offset + EMBEDDING_BATCH_SIZE);
      const started = Date.now();
      let output: FeatureExtractionOutput;
      try {
        output = await this.client.featureExtraction(
          {
            model: EMBEDDING_MODEL,
            provider: EMBEDDING_PROVIDER,
            inputs: [...batch],
            normalize: true,
            truncate: true,
            truncation_direction: "right",
          },
          { retry_on_error: false },
        );
      } catch {
        throw new EmbeddingError("The embedding service could not retrieve candidate evidence.");
      } finally {
        this.usage.calls += 1;
        this.usage.texts += batch.length;
        this.usage.estimatedTokens += batch.reduce(
          (sum, text) => sum + Math.ceil(text.length / 4),
          0,
        );
        this.usage.latencyMs += Date.now() - started;
      }
      vectors.push(...normalizeEmbeddingOutput(output, batch.length));
    }
    return vectors;
  }
}
