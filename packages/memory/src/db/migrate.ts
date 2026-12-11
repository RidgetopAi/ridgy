import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { isPgvectorAvailable } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

export interface MigrateOptions {
  /**
   * When false (default), fails loudly if pgvector is not installed on Postgres.
   * When true, adapts vector(768) -> double precision[] for local dev/tests before pgvector is installed.
   */
  allowFallbackWithoutPgvector?: boolean;
}

export interface MigrateResult {
  applied: string[];
  hasPgvector: boolean;
}

export async function runMigrations(
  pool: Pool,
  options: MigrateOptions = {}
): Promise<MigrateResult> {
  const pgvectorAvailable = await isPgvectorAvailable(pool);
  if (!pgvectorAvailable && !options.allowFallbackWithoutPgvector) {
    throw new Error(
      'pgvector extension is not installed on this PostgreSQL server. ' +
        'Install pgvector (e.g. `yay -S pgvector` or build from source) or run with docker-compose.yml.'
    );
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS _ridgy_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const existing = await pool.query<{ name: string }>(`SELECT name FROM _ridgy_migrations`);
  const appliedSet = new Set(existing.rows.map((r) => r.name));
  const applied: string[] = [];

  for (const file of files) {
    if (appliedSet.has(file)) continue;
    let sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');

    if (!pgvectorAvailable && options.allowFallbackWithoutPgvector) {
      sql = sql
        .replace(/CREATE EXTENSION IF NOT EXISTS vector;/gi, '-- pgvector fallback mode')
        .replace(/vector\(\d+\)/gi, 'DOUBLE PRECISION[]')
        .replace(/CREATE INDEX IF NOT EXISTS idx_\w+_embedding_hnsw[\s\S]*?;/gi, '-- skipped hnsw in fallback mode');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(`INSERT INTO _ridgy_migrations (name) VALUES ($1)`, [file]);
      await client.query('COMMIT');
      applied.push(file);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return { applied, hasPgvector: pgvectorAvailable };
}
