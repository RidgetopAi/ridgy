import { loadServerConfig } from '../config/env.js';
import { createDbPool } from './pool.js';
import { runAllMigrations } from './migrate.js';

async function main() {
  const config = loadServerConfig();
  const pool = createDbPool(config.databaseUrl);
  try {
    const result = await runAllMigrations(pool);
    console.log('Migrations complete:', result);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
