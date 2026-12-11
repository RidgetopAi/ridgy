#!/usr/bin/env node
/**
 * Minimal CLI for Ridgy Core Memory:
 *   npx tsx src/cli.ts migrate [--allow-fallback]
 *   npx tsx src/cli.ts briefing <userId>
 *   npx tsx src/cli.ts recall <userId> <query>
 *   npx tsx src/cli.ts consolidate [conversationId]
 */

import { RidgyMemory } from './index.js';

async function main() {
  const [, , cmd, ...args] = process.argv;
  const ridgy = new RidgyMemory({ autoScheduleConsolidation: false });

  try {
    if (cmd === 'migrate') {
      const allowFallback = args.includes('--allow-fallback');
      const res = await ridgy.migrate({ allowFallbackWithoutPgvector: allowFallback });
      console.log(
        `Migrations complete (pgvector=${res.hasPgvector}): ${
          res.applied.length ? res.applied.join(', ') : 'up to date'
        }`
      );
    } else if (cmd === 'briefing') {
      const userId = args[0] || 'brian';
      const res = await ridgy.getPassiveBriefing(userId);
      console.log(res.text);
      console.error(`\n[${res.wordCount} words | ${res.latencyMs}ms]`);
    } else if (cmd === 'recall') {
      const [userId, ...rest] = args;
      const query = rest.join(' ').trim();
      if (!userId || !query) {
        console.error('Usage: recall <userId> <query>');
        process.exitCode = 1;
        return;
      }
      const res = await ridgy.recallMemory(userId, { query });
      console.log(res.briefing);
    } else if (cmd === 'consolidate') {
      const convId = args[0];
      if (convId) {
        const res = await ridgy.consolidateConversation(convId, 'manual');
        console.log(JSON.stringify(res, null, 2));
      } else {
        const res = await ridgy.consolidateIdleConversations();
        console.log(JSON.stringify(res, null, 2));
      }
    } else {
      console.log('Commands: migrate [--allow-fallback] | briefing <userId> | recall <userId> <query> | consolidate [conversationId]');
    }
  } finally {
    await ridgy.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
