import { Pool } from 'pg';

export function createPool(databaseUrl: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
  });
}

export async function detectPgvector(pool: Pool): Promise<boolean> {
  const res = await pool.query<{ ok: number }>(
    `SELECT 1 AS ok FROM pg_extension WHERE extname = 'vector' LIMIT 1`
  );
  return res.rowCount !== null && res.rowCount > 0;
}

export async function isPgvectorAvailable(pool: Pool): Promise<boolean> {
  const res = await pool.query<{ ok: number }>(
    `SELECT 1 AS ok FROM pg_available_extensions WHERE name = 'vector' LIMIT 1`
  );
  return res.rowCount !== null && res.rowCount > 0;
}

export function toSqlVector(vec: number[] | null, hasPgvector: boolean): string | number[] | null {
  if (!vec) return null;
  if (hasPgvector) {
    return `[${vec.join(',')}]`;
  }
  return vec;
}

export function fromSqlVector(raw: unknown): number[] | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) return raw.map(Number);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      const inner = trimmed.slice(1, -1).trim();
      if (!inner) return [];
      return inner.split(',').map(Number);
    }
  }
  return null;
}
