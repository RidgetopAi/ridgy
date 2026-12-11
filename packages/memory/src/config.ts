import fs from 'node:fs';
import path from 'node:path';

export interface RidgyConfig {
  databaseUrl: string;
  subqApiKey: string;
  subqModel: string;
  subqReasoningEffort: 'low' | 'medium' | 'high';
  embeddingUrl: string;
  embeddingModel: string;
  embeddingDim: number;
  consolidationInactivityMs: number;
}

export function loadDotEnv(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

export function loadConfig(overrides: Partial<RidgyConfig> = {}): RidgyConfig {
  loadDotEnv(path.resolve(process.cwd(), '.env'));

  return {
    databaseUrl:
      overrides.databaseUrl ??
      process.env.DATABASE_URL ??
      'postgresql://postgres@localhost:5432/ridgy_memory',
    subqApiKey: overrides.subqApiKey ?? process.env.SUBQ_API_KEY ?? '',
    subqModel: overrides.subqModel ?? process.env.SUBQ_MODEL ?? 'subq-savant-1.4',
    subqReasoningEffort:
      overrides.subqReasoningEffort ??
      ((process.env.SUBQ_REASONING_EFFORT as 'low' | 'medium' | 'high') || 'low'),
    embeddingUrl:
      overrides.embeddingUrl ??
      process.env.EMBEDDING_URL ??
      'http://127.0.0.1:11434/api/embed',
    embeddingModel:
      overrides.embeddingModel ??
      process.env.EMBEDDING_MODEL ??
      'embeddinggemma',
    embeddingDim:
      overrides.embeddingDim ?? Number(process.env.EMBEDDING_DIM || 768),
    consolidationInactivityMs:
      overrides.consolidationInactivityMs ??
      Number(process.env.CONSOLIDATION_INACTIVITY_MS || 15 * 60 * 1000),
  };
}
