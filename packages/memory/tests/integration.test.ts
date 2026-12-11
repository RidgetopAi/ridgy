import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import {
  RidgyMemory,
  createDeterministicTestEmbedder,
  type ExtractorFn,
} from '../src/index.js';

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL || 'postgresql://postgres@localhost:5432/postgres';
const TEST_DB = 'ridgy_memory_test';
const TEST_DB_URL = process.env.TEST_DATABASE_URL || `postgresql://postgres@localhost:5432/${TEST_DB}`;

async function recreateTestDatabase() {
  const admin = new Pool({ connectionString: ADMIN_URL });
  try {
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [TEST_DB]
    );
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
    await admin.query(`CREATE DATABASE ${TEST_DB} TEMPLATE template0`);
  } finally {
    await admin.end();
  }
}

test('End-to-end Postgres integration: conversations, save_memory + consolidation dedupe, 2 Ricks, Day +180 dormant recall, passive briefing, multi-user isolation', async () => {
  await recreateTestDatabase();

  // Stub extractor returning deterministic Step 1 output (including 1 duplicate of an agent_tool save)
  const stubExtractor: ExtractorFn = async ({ turns }) => {
    assert.ok(turns.some((t) => t.role === 'assistant'), 'consolidation must include assistant turns');
    return {
      conversation_summary: 'Brian got a $4,200 hardwood quote from Rick at Lynchburg Flooring and confirmed dinner with his brother-in-law Rick.',
      memories: [
        {
          content: 'Brian lives in Lynchburg, Virginia and prefers direct, concise engineering feedback.',
          kind: 'identity',
          durability: 'permanent',
          emotional_weight: 0.25,
          emotion_label: 'neutral',
          certainty: 1.0,
          event_date: null,
          entities: [],
        },
        {
          // Exact semantic duplicate of what the agent already saved via save_memory!
          content: 'Rick at Lynchburg Flooring quoted $4,200 for the living room hardwood install.',
          kind: 'event',
          durability: 'short_term',
          emotional_weight: 0.3,
          emotion_label: 'neutral',
          certainty: 0.95,
          event_date: '2026-12-08',
          entities: [
            { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
            { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring company' },
          ],
        },
        {
          content: 'Dinner with Rick (brother-in-law) is scheduled for December 12.',
          kind: 'event',
          durability: 'short_term',
          emotional_weight: 0.45,
          emotion_label: 'excited',
          certainty: 1.0,
          event_date: '2026-12-12',
          entities: [{ name: 'Rick', type: 'person', role: 'brother-in-law' }],
        },
        {
          content: 'Sherrie had a late-night ER scare last month that left Brian deeply stressed.',
          kind: 'event',
          durability: 'long_term',
          emotional_weight: 0.85,
          emotion_label: 'stressed',
          certainty: 1.0,
          event_date: '2026-11-10',
          entities: [{ name: 'Sherrie', type: 'person', role: 'wife' }],
        },
      ],
      usage: { inputTokens: 300, outputTokens: 150, reasoningTokens: 40, costUsd: 0.000105, latencyMs: 120 },
    };
  };

  const ridgy = new RidgyMemory({
    config: { databaseUrl: TEST_DB_URL, consolidationInactivityMs: 60_000 },
    extractor: stubExtractor,
    embedder: createDeterministicTestEmbedder(768),
    autoScheduleConsolidation: false,
  });

  try {
    const mig = await ridgy.migrate({ allowFallbackWithoutPgvector: true });
    assert.ok(mig.applied.includes('001_init.sql'));

    const day0 = new Date('2026-12-04T15:00:00Z');
    const conv = await ridgy.startConversation('brian', day0);
    await ridgy.addMessage(conv.id, 'user', 'Rick at Lynchburg Flooring quoted $4,200 for the hardwood.', day0);
    await ridgy.addMessage(conv.id, 'assistant', 'Got it — I will save that quote and keep track of it.', day0);

    // 1. Agent calls save_memory in real time for the quote
    const liveSave = await ridgy.saveMemory('brian', {
      content: 'Rick at Lynchburg Flooring quoted $4,200 for the living room hardwood install.',
      kind: 'event',
      durability: 'short_term',
      emotional_weight: 0.3,
      emotion_label: 'neutral',
      event_date: '2026-12-08',
      entities: [
        { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
        { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring company' },
      ],
      conversationId: conv.id,
      capturedAt: day0,
    });
    assert.equal(liveSave.deduped, false);
    assert.equal(liveSave.entitiesLinked.length, 2);

    // 2. Consolidation runs on conversation end — MUST dedupe the quote, keep the other 3!
    const cons = await ridgy.endConversation(conv.id, day0);
    assert.equal(cons.messagesProcessed, 2);
    assert.equal(cons.memoriesDeduped, 1, 'should dedupe already-saved agent_tool memory');
    assert.equal(cons.memoriesCreated, 3);
    assert.ok(cons.summary?.includes('Lynchburg Flooring'));

    // 3. Verify 2 Ricks disambiguated into 2 distinct person entities
    const entities = await ridgy.repo.getEntitiesForUser('brian');
    const ricks = entities.filter((e) => e.normalized_name === 'rick');
    assert.equal(ricks.length, 2, 'should split dealer Rick and brother-in-law Rick');

    // 4. Verify supersedes edge: save a memory that supersedes the flooring quote
    const day2 = new Date('2026-12-06T12:00:00Z');
    const supSave = await ridgy.saveMemory('brian', {
      content: 'Switched from the $4,200 quote — Rick at Lynchburg Flooring revised the living room hardwood install to $3,900.',
      kind: 'decision',
      durability: 'long_term',
      emotional_weight: 0.5,
      emotion_label: 'relieved',
      entities: [
        { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
        { name: 'Lynchburg Flooring', type: 'organization' },
      ],
      supersedes_hint: 'hardwood install quote $4,200',
      capturedAt: day2,
    });
    assert.ok(supSave.supersededMemoryIds.includes(liveSave.memory.id), 'should supersede older quote');

    // 5. Passive Start-of-Chat Briefing on Day +2 (4 slots, <= 460 words, superseded excluded)
    const briefing = await ridgy.getPassiveBriefing('brian', { now: day2 });
    assert.ok(briefing.wordCount > 20 && briefing.wordCount <= 460, `wordCount=${briefing.wordCount}`);
    assert.ok(briefing.text.includes('Core Identity & Preferences'));
    assert.ok(briefing.text.includes('Upcoming & Date-Driven'));
    assert.ok(briefing.text.includes('Most Recent Context'));
    assert.ok(briefing.text.includes('Top Active Memories'));
    const briefingMemIds = new Set([
      ...briefing.slots.core.map((m) => m.id),
      ...briefing.slots.upcoming.map((m) => m.id),
      ...briefing.slots.topActive.map((m) => m.id),
    ]);
    assert.ok(!briefingMemIds.has(liveSave.memory.id), 'superseded memory must not appear in passive briefing slots');
    assert.ok(briefing.text.includes('Sherrie'), 'high-emotion memory should surface in briefing');

    // 6. Recall at Day +180: rescue dormant memories via org -> affiliated_with -> Rick AND bump recall_count
    const day180 = new Date(day0.getTime() + 180 * 86_400_000);
    const recall = await ridgy.recallMemory('brian', {
      query: 'Lynchburg Flooring',
      now: day180,
    });
    assert.ok(recall.story.length >= 2);
    assert.ok(recall.briefing.includes('$3,900'));
    assert.ok(recall.briefing.includes('*(superseded)*'));

    // Verify recall_count incremented in Postgres for non-superseded recalled memory
    const [refreshed] = await ridgy.repo.getMemoriesByIds('brian', [supSave.memory.id]);
    assert.equal(refreshed.recall_count, 1, 'recall_memory must increment recall_count');

    // 7. Multi-user isolation: another user sees zero of Brian's memories
    const otherBriefing = await ridgy.getPassiveBriefing('alice', { now: day2 });
    assert.equal(otherBriefing.slots.core.length, 0);
    assert.equal(otherBriefing.slots.upcoming.length, 0);
    const otherRecall = await ridgy.recallMemory('alice', { query: 'Lynchburg Flooring', now: day180 });
    assert.equal(otherRecall.story.length, 0);
  } finally {
    await ridgy.close();
  }
});
