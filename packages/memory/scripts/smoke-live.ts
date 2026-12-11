/**
 * Live End-to-End Smoke Test:
 *   - Real PostgreSQL 18.6 + native pgvector 0.8.7 (vector(768) + HNSW)
 *   - Real local Ollama `embeddinggemma` (768d)
 *   - Real SubQ `subq-savant-1.4` (low) episodic extraction
 *
 * Uses an isolated `smoke-live-user` and cleans up its rows before starting.
 */

import { RidgyMemory } from '../src/index.js';

const USER_ID = 'smoke-live-user';

async function main() {
  const ridgy = new RidgyMemory({ autoScheduleConsolidation: false });

  try {
    // Clean any prior smoke-test rows for idempotency
    await ridgy.pool.query(`DELETE FROM edges WHERE user_id = $1`, [USER_ID]);
    await ridgy.pool.query(`DELETE FROM entities WHERE user_id = $1`, [USER_ID]);
    await ridgy.pool.query(`DELETE FROM memories WHERE user_id = $1`, [USER_ID]);
    await ridgy.pool.query(`DELETE FROM conversations WHERE user_id = $1`, [USER_ID]);

    const pgv = await ridgy.repo.hasPgvector();
    console.log(`1. Postgres + native pgvector active: ${pgv}`);
    if (!pgv) throw new Error('Expected native pgvector to be active on ridgy_memory!');

    const day0 = new Date('2026-12-04T18:00:00Z');
    const conv = await ridgy.startConversation(USER_ID, day0);

    // Realistic multi-turn conversation (user + assistant)
    await ridgy.addMessage(
      conv.id,
      'user',
      "Hey Ridgy — quick update. Rick over at Lynchburg Flooring sent the hardwood quote: $4,200, install slot is December 10. Also I'm grabbing dinner with my brother-in-law Rick on December 12.",
      day0
    );
    await ridgy.addMessage(
      conv.id,
      'assistant',
      'Got it — I will remember the $4,200 hardwood quote from Rick at Lynchburg Flooring for Dec 10, and dinner with your brother-in-law Rick on Dec 12.',
      day0
    );
    await ridgy.addMessage(
      conv.id,
      'user',
      "Oh and I'm honestly still rattled from Sherrie's ER scare last week, so I decided we're keeping weekends completely unscheduled through January. By the way, I always prefer direct, concise answers without fluff.",
      day0
    );
    await ridgy.addMessage(
      conv.id,
      'assistant',
      "Totally understandable after Sherrie's ER scare — keeping weekends clear through January sounds like the right call, and I'll keep things direct and concise.",
      day0
    );

    // Simulate agent calling save_memory mid-chat for the urgent flooring quote
    const t0 = Date.now();
    const saved = await ridgy.saveMemory(USER_ID, {
      content: 'Rick at Lynchburg Flooring quoted $4,200 for hardwood installation scheduled for December 10, 2026.',
      kind: 'event',
      durability: 'short_term',
      emotional_weight: 0.3,
      emotion_label: 'neutral',
      event_date: '2026-12-10',
      entities: [
        { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
        { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring dealer' },
      ],
      conversationId: conv.id,
      capturedAt: day0,
    });
    console.log(
      `2. save_memory (live Gemma 768d embed): id=${saved.memory.id.slice(0, 8)} ` +
        `dim=${saved.memory.embedding?.length} entities=${saved.entitiesLinked.length} edges=${saved.edgesCreated} (${Date.now() - t0}ms)`
    );

    // Run real SubQ Savant-1.4-low consolidation on conversation end
    const t1 = Date.now();
    const cons = await ridgy.endConversation(conv.id, day0);
    console.log(
      `3. endConversation (live SubQ Savant-1.4-low + Gemma 768d): ` +
        `msgs=${cons.messagesProcessed} created=${cons.memoriesCreated} deduped=${cons.memoriesDeduped} ` +
        `edges=${cons.edgesCreated} cost=$${cons.costUsd} (${Date.now() - t1}ms)`
    );
    console.log(`   Summary: ${cons.summary}`);

    const entities = await ridgy.repo.getEntitiesForUser(USER_ID);
    const ricks = entities.filter((e) => e.normalized_name === 'rick');
    console.log(
      `4. Entities resolved: total=${entities.length}, Ricks=${ricks.length} ` +
        `(${ricks.map((r) => `${r.canonical_name}[${r.roles.join(', ')}]`).join(' | ')})`
    );

    // Passive Start-of-Chat Briefing (zero LLM call)
    const day1 = new Date('2026-12-05T14:00:00Z');
    const briefing = await ridgy.getPassiveBriefing(USER_ID, { now: day1 });
    console.log(
      `\n5. Passive Start-of-Chat Briefing (${briefing.wordCount} words, ${briefing.latencyMs}ms):\n` +
        `----------------------------------------\n${briefing.text}\n----------------------------------------`
    );

    // Active Story Recall at Day +180 (rescuing dormant flooring quote via HNSW + affiliated_with)
    const day180 = new Date(day0.getTime() + 180 * 86_400_000);
    const t2 = Date.now();
    const recall = await ridgy.recallMemory(USER_ID, {
      query: 'Lynchburg Flooring hardwood quote',
      now: day180,
    });
    console.log(
      `\n6. recall_memory at Day +180 (${Date.now() - t2}ms, story=${recall.story.length}, dormantRescued=${recall.dormantRescued}):\n` +
        `----------------------------------------\n${recall.briefing}\n----------------------------------------`
    );
  } finally {
    await ridgy.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
