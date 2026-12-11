/**
 * Local Gemma 768d Embedding Client (matching Mandrel's Gemma embeddings).
 * Supports Ollama (/api/embed or /api/embeddings) and OpenAI-compatible (/v1/embeddings).
 */

export type EmbedFn = (text: string) => Promise<number[]>;

export interface GemmaEmbeddingOptions {
  url: string;
  model: string;
  dim?: number;
  apiKey?: string;
}

function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec;
  return vec.map((v) => v / norm);
}

export function createGemmaEmbedder(options: GemmaEmbeddingOptions): EmbedFn {
  const dim = options.dim ?? 768;

  return async (text: string): Promise<number[]> => {
    const input = text.trim();
    if (!input) return new Array(dim).fill(0);

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

    const isLegacyOllama = options.url.endsWith('/api/embeddings');
    const body = isLegacyOllama
      ? { model: options.model, prompt: input }
      : { model: options.model, input };

    const res = await fetch(options.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    const data = (await res.json().catch(() => ({}))) as {
      embedding?: number[];
      embeddings?: number[][];
      data?: Array<{ embedding?: number[] }>;
      error?: string | { message?: string };
    };

    if (!res.ok) {
      const msg =
        typeof data.error === 'string'
          ? data.error
          : data.error?.message || `HTTP ${res.status} ${res.statusText}`;
      throw new Error(`Gemma embedding error (${options.model}): ${msg}`);
    }

    const vec =
      data.embeddings?.[0] ??
      data.embedding ??
      data.data?.[0]?.embedding;

    if (!Array.isArray(vec) || vec.length === 0) {
      throw new Error(`Unexpected embedding response from ${options.url}`);
    }
    if (vec.length !== dim) {
      throw new Error(`Expected ${dim}d embedding from ${options.model}, got ${vec.length}d`);
    }

    return l2Normalize(vec);
  };
}

/**
 * Deterministic token-hashed 768d embedder for offline unit & Postgres integration tests.
 * Produces real cosine similarity between texts sharing words/phrases.
 */
export function createDeterministicTestEmbedder(dim = 768): EmbedFn {
  return async (text: string): Promise<number[]> => {
    const vec = new Array<number>(dim).fill(0);
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    for (const tok of tokens) {
      let h1 = 2166136261;
      let h2 = 5381;
      for (let i = 0; i < tok.length; i++) {
        h1 ^= tok.charCodeAt(i);
        h1 = Math.imul(h1, 16777619);
        h2 = ((h2 << 5) + h2) ^ tok.charCodeAt(i);
      }
      const idx1 = Math.abs(h1) % dim;
      const idx2 = Math.abs(h2) % dim;
      vec[idx1] += 1.0;
      vec[idx2] += 0.5;
    }

    return l2Normalize(vec);
  };
}
