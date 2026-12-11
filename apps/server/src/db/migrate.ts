import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { runMigrations as runMemoryMigrations } from '@ridgy/memory';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

export interface ServerMigrateResult {
  memoryApplied: string[];
  serverApplied: string[];
}

export async function runAllMigrations(
  pool: Pool,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR
): Promise<ServerMigrateResult> {
  // 1. Run @ridgy/memory schema migrations first
  const memResult = await runMemoryMigrations(pool);

  // 2. Run @ridgy/server migrations tracked in ridgy_server_migrations
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ridgy_server_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRes = await pool.query<{ filename: string }>(
    'SELECT filename FROM ridgy_server_migrations'
  );
  const alreadyApplied = new Set(appliedRes.rows.map((r) => r.filename));

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const serverApplied: string[] = [];
  for (const filename of files) {
    if (alreadyApplied.has(filename)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, filename), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO ridgy_server_migrations (filename) VALUES ($1)', [filename]);
      await client.query('COMMIT');
      serverApplied.push(filename);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    memoryApplied: memResult.applied,
    serverApplied,
  };
}
