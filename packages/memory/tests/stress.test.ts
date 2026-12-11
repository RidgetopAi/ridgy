/**
 * Ridgy Memory — Scale, Time-Travel & Boundary Stress Suite ("Strong Bones" Verification)
 *
 * Tests #2 (6 Months in 60 Seconds: scale, briefing discipline, superseding, decay/dormant rescue,
 * entity disambiguation, latency) and #4 (Plugin-Grade Boundaries: multi-user isolation under load,
 * consolidation idempotency, partial-crash recovery, re-opened conversations).
 *
 * Runs against isolated `ridgy_memory_test` DB — never touches live `ridgy_memory`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import {
  RidgyMemory,
  createDeterministicTestEmbedder,
  type EmbedFn,
  type ExtractedMemoryInput,
  type ExtractorFn,
} from '../src/index.js';

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL || 'postgresql://postgres@localhost:5432/postgres';
const TEST_DB = 'ridgy_memory_stress_test';
const TEST_DB_URL = process.env.TEST_STRESS_DATABASE_URL || `postgresql://postgres@localhost:5432/${TEST_DB}`;

const DAY_MS = 86_400_000;

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * DAY_MS);
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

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

test('Stress #2: 6 months in 60 seconds — 350+ memories, briefing discipline, superseding, decay/rescue, entity hygiene, latency', async () => {
  await recreateTestDatabase();

  const day0 = new Date('2026-01-01T14:00:00Z');
  const baseEmbedder = createDeterministicTestEmbedder(768);

  // Scripted extractor keyed by conversation tag embedded in the user message
  const scriptByTag = new Map<string, { summary: string; memories: ExtractedMemoryInput[] }>();
  const scriptedExtractor: ExtractorFn = async ({ turns }) => {
    const joined = turns.map((t) => t.content).join('\n');
    const match = joined.match(/\[CONV:([^\]]+)\]/);
    const key = match ? match[1] : 'unknown';
    const script = scriptByTag.get(key) ?? { summary: '', memories: [] };
    return {
      conversation_summary: script.summary,
      memories: script.memories,
      usage: { inputTokens: 200, outputTokens: 100, reasoningTokens: 20, costUsd: 0.0001, latencyMs: 10 },
    };
  };

  const ridgy = new RidgyMemory({
    config: { databaseUrl: TEST_DB_URL, consolidationInactivityMs: 15 * 60_000 },
    extractor: scriptedExtractor,
    embedder: baseEmbedder,
    autoScheduleConsolidation: false,
  });

  try {
    await ridgy.migrate({ allowFallbackWithoutPgvector: false });

    const userId = 'stress_user_a';

    // Helper to simulate a conversation on a specific simulated day
    async function runSimulatedConversation(
      tag: string,
      dayOffset: number,
      summary: string,
      memories: ExtractedMemoryInput[]
    ) {
      const ts = addDays(day0, dayOffset);
      scriptByTag.set(tag, { summary, memories });
      const conv = await ridgy.startConversation(userId, ts);
      await ridgy.addMessage(conv.id, 'user', `[CONV:${tag}] Simulated user turn on day ${dayOffset}`, ts);
      await ridgy.addMessage(conv.id, 'assistant', `Acknowledged day ${dayOffset}`, ts);
      return ridgy.endConversation(conv.id, ts);
    }

    // 1. Seed core identity, preferences, relationships, and two distinct "Rick" people on Day 0–5
    await runSimulatedConversation('core-0', 0, 'Established core profile, family, and coffee preference.', [
      {
        content: 'User lives in Richmond, Virginia and works as a regional flooring rep for Elias Wilf.',
        kind: 'identity',
        durability: 'permanent',
        emotional_weight: 0.3,
        emotion_label: 'neutral',
        certainty: 1.0,
        event_date: null,
        entities: [
          { name: 'Richmond', type: 'place', role: 'home city' },
          { name: 'Elias Wilf', type: 'organization', role: 'employer flooring distributor' },
        ],
      },
      {
        content: 'User prefers dark roast coffee every morning before starting work.',
        kind: 'preference',
        durability: 'long_term',
        emotional_weight: 0.25,
        emotion_label: 'neutral',
        certainty: 1.0,
        event_date: null,
        entities: [], // Deliberately entity-less preference!
      },
      {
        content: 'User prefers direct, concise engineering answers without fluff.',
        kind: 'preference',
        durability: 'permanent',
        emotional_weight: 0.3,
        emotion_label: 'neutral',
        certainty: 1.0,
        event_date: null,
        entities: [],
      },
      {
        content: 'Sherrie is the user wife; they love quiet weekends on their ridge.',
        kind: 'relationship',
        durability: 'permanent',
        emotional_weight: 0.75,
        emotion_label: 'grateful',
        certainty: 1.0,
        event_date: null,
        entities: [{ name: 'Sherrie', type: 'person', role: 'wife' }],
      },
    ]);

    await runSimulatedConversation('ricks-1', 5, 'Two different Ricks mentioned: dealer and brother-in-law.', [
      {
        content: 'Rick at Lynchburg Flooring quoted $4,200 for the oak flooring install.',
        kind: 'event',
        durability: 'short_term',
        emotional_weight: 0.25,
        emotion_label: 'neutral',
        certainty: 1.0,
        event_date: isoDate(addDays(day0, 12)),
        entities: [
          { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
          { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring dealer' },
        ],
      },
      {
        content: 'Dinner with brother-in-law Rick planned for January 14.',
        kind: 'event',
        durability: 'short_term',
        emotional_weight: 0.45,
        emotion_label: 'excited',
        certainty: 1.0,
        event_date: isoDate(addDays(day0, 13)),
        entities: [{ name: 'Rick', type: 'person', role: 'brother-in-law' }],
      },
      {
        // Low-salience ephemeral memory that should decay to dormant by Day 180
        content: 'Picked up a temporary parking pass for the Roanoke Trade Show booth #412.',
        kind: 'fact',
        durability: 'ephemeral',
        emotional_weight: 0.1,
        emotion_label: 'neutral',
        certainty: 1.0,
        event_date: null,
        entities: [{ name: 'Roanoke Trade Show', type: 'event' as unknown as 'concept', role: 'trade event' }],
      },
    ]);

    // 2. Simulate 45 conversations across 6 months (~360 distinct memories) to test scale & saturation
    const distinctTemplates = [
      (i: number) => `Account Alpha${i} ordered white oak engineered planks for showroom remodel wave ${i}.`,
      (i: number) => `Warehouse logistics call for district ${i}: pallet freight delay resolved with carrier.`,
      (i: number) => `Trained retail sales associate Jordan${i} on moisture barrier warranty terms.`,
      (i: number) => `Reviewed quarterly rebate tier targets for dealership North${i} in territory review.`,
      (i: number) => `Customer sample board refresh shipped to showroom South${i} with matte walnut swatches.`,
      (i: number) => `Discussed installer scheduling bottleneck and underlayment adhesive stock at West${i}.`,
      (i: number) => `Followed up on unpaid invoice reconciliation and credit memo for partner East${i}.`,
      (i: number) => `Noted competitor pricing shift on luxury vinyl tile during market visit #${i}.`,
    ];
    for (let i = 1; i <= 44; i++) {
      const dayOffset = Math.round(10 + (i * 165) / 44); // spreads across Days 10..175
      const batch: ExtractedMemoryInput[] = [];
      for (let j = 0; j < distinctTemplates.length; j++) {
        const isLongTerm = j < 5;
        batch.push({
          content: distinctTemplates[j](i),
          kind: j % 3 === 0 ? 'goal' : 'fact',
          durability: isLongTerm ? 'long_term' : 'short_term',
          emotional_weight: isLongTerm ? 0.45 : 0.2,
          emotion_label: 'neutral',
          certainty: 0.95,
          event_date: null,
          entities: [{ name: `Alpha${i}`, type: 'organization', role: 'flooring account' }],
        });
      }
      await runSimulatedConversation(`bulk-${i}`, dayOffset, `Day ${dayOffset} routine account check-in for Alpha${i}.`, batch);
    }

    // 3. Mid-year belief updates & superseding (Day 120):
    //    (a) Entity-less preference reversal (coffee -> matcha tea)
    //    (b) Cross-entity relocation (Richmond -> Lynchburg, only tagging Lynchburg)
    //    (c) Same-entity quote revision (Rick $4,200 -> $3,850)
    const day120 = addDays(day0, 120);
    const coffeeUpdate = await ridgy.saveMemory(userId, {
      content: 'User no longer drinks dark roast coffee every morning; switched from dark roast coffee to green matcha tea.',
      kind: 'preference',
      durability: 'long_term',
      emotional_weight: 0.4,
      emotion_label: 'neutral',
      entities: [],
      supersedes_hint: 'dark roast coffee morning',
      capturedAt: day120,
    });
    assert.ok(
      coffeeUpdate.supersededMemoryIds.length >= 1,
      'entity-less preference change must supersede earlier coffee preference'
    );

    const moveUpdate = await ridgy.saveMemory(userId, {
      content: 'User moved from Richmond, Virginia to a mountain ridge in southwest Virginia near Lynchburg.',
      kind: 'identity',
      durability: 'permanent',
      emotional_weight: 0.7,
      emotion_label: 'excited',
      entities: [{ name: 'Lynchburg', type: 'place', role: 'new home area' }],
      supersedes_hint: 'lives in Richmond Virginia',
      capturedAt: day120,
    });
    assert.ok(
      moveUpdate.supersededMemoryIds.length >= 1,
      'relocation update must supersede earlier Richmond home memory even when Richmond is not tagged on the new memory'
    );

    const quoteUpdate = await ridgy.saveMemory(userId, {
      content: 'Switched from the $4,200 oak flooring quote — Rick at Lynchburg Flooring revised the install to $3,850.',
      kind: 'decision',
      durability: 'long_term',
      emotional_weight: 0.5,
      emotion_label: 'relieved',
      entities: [
        { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
        { name: 'Lynchburg Flooring', type: 'organization' },
      ],
      supersedes_hint: 'oak flooring quote $4,200',
      capturedAt: day120,
    });
    assert.ok(quoteUpdate.supersededMemoryIds.length >= 1, 'revised quote must supersede $4,200 quote');

    // 4. Add a low-strength upcoming event on Day 178 scheduled for Day 183 (5 days away)
    //    At 350+ memories, this MUST still appear in Slot 2 even if >250 other memories have higher cached_strength!
    const day178 = addDays(day0, 178);
    const day180 = addDays(day0, 180);
    const upcomingDate = isoDate(addDays(day0, 183));
    await runSimulatedConversation('upcoming-178', 178, 'Scheduled dentist checkup and caught up on summer plans.', [
      {
        content: 'Dentist annual checkup scheduled with Dr. Patel on July 3.',
        kind: 'event',
        durability: 'short_term',
        emotional_weight: 0.15,
        emotion_label: 'neutral',
        certainty: 1.0,
        event_date: upcomingDate,
        entities: [{ name: 'Dr. Patel', type: 'person', role: 'dentist' }],
      },
    ]);

    // Verify total memory count is truly at scale (>= 350)
    const countRes = await ridgy.pool.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM memories WHERE user_id = $1`,
      [userId]
    );
    const totalMems = Number(countRes.rows[0].c);
    assert.ok(totalMems >= 350, `expected >= 350 memories, got ${totalMems}`);

    // 5. Passive Briefing on Day 180: speed, word budget, Slot 2 upcoming event, Slot 3 recent conv, no superseded leaks
    const bStart = Date.now();
    const briefing = await ridgy.getPassiveBriefing(userId, { now: day180 });
    const briefingMs = Date.now() - bStart;

    assert.ok(briefing.wordCount <= 460, `briefing exceeded 460 words: ${briefing.wordCount}`);
    assert.ok(briefingMs < 150, `briefing too slow at ${totalMems} memories: ${briefingMs}ms`);
    assert.ok(
      briefing.slots.upcoming.some((m) => m.content.includes('Dr. Patel')),
      'Slot 2 must surface upcoming dentist appointment even when >350 memories exist'
    );
    assert.ok(
      briefing.text.includes('Dentist annual checkup'),
      'briefing text must include upcoming dentist checkup'
    );
    assert.ok(
      briefing.slots.recentSummaries.length >= 1 &&
        briefing.text.includes('Scheduled dentist checkup and caught up on summer plans'),
      'Slot 3 must use simulated `now` (Day 180) rather than wall-clock NOW()'
    );
    assert.ok(
      !briefing.text.includes('prefers dark roast coffee every morning'),
      'superseded coffee preference must not appear in passive briefing'
    );
    assert.ok(
      !briefing.text.includes('booth #412'),
      'dormant ephemeral trade-show parking pass must stay out of passive briefing on Day 180'
    );

    // 6. Dormant rescue at Day 180 + latency check
    const rStart = Date.now();
    const dormantRecall = await ridgy.recallMemory(userId, {
      query: 'Roanoke Trade Show parking pass booth 412',
      now: day180,
    });
    const recallMs = Date.now() - rStart;

    assert.ok(recallMs < 150, `recall_memory too slow at ${totalMems} memories: ${recallMs}ms`);
    assert.ok(
      dormantRecall.story.some((item) => item.memory.content.includes('booth #412')),
      'recall_memory must rescue dormant ephemeral memory from 175 days ago'
    );
    assert.ok(
      dormantRecall.dormantRescued >= 1,
      `expected dormantRescued >= 1, got ${dormantRecall.dormantRescued}`
    );

    // 7. Entity disambiguation hygiene: still exactly 2 distinct "Rick" person entities
    const entities = await ridgy.repo.getEntitiesForUser(userId);
    const ricks = entities.filter((e) => e.normalized_name === 'rick' && e.entity_type === 'person');
    assert.equal(ricks.length, 2, `expected exactly 2 distinct Ricks, got ${ricks.length}`);

    console.log(
      `[Stress #2] OK: ${totalMems} memories, briefing=${briefing.wordCount}w in ${briefingMs}ms, recall=${recallMs}ms, dormantRescued=${dormantRecall.dormantRescued}`
    );
  } finally {
    await ridgy.close();
  }
});

test('Stress #4: Plugin boundaries — multi-user isolation under overlapping entities, consolidation idempotency, partial-crash recovery, re-opened conversation', async () => {
  await recreateTestDatabase();

  const day0 = new Date('2026-06-01T12:00:00Z');
  const baseEmbedder = createDeterministicTestEmbedder(768);

  // Controllable embedder that can simulate a mid-consolidation crash on a specific call
  let failOnCall: number | null = null;
  let embedCalls = 0;
  const flakyEmbedder: EmbedFn = async (text) => {
    embedCalls++;
    if (failOnCall !== null && embedCalls === failOnCall) {
      throw new Error('Simulated Ollama timeout mid-consolidation');
    }
    return baseEmbedder(text);
  };

  let extractCount = 0;
  let nextSummary: string | null = 'Initial summary for crash-recovery conversation.';
  let nextMemories: ExtractedMemoryInput[] = [];

  const mockExtractor: ExtractorFn = async () => {
    extractCount++;
    return {
      conversation_summary: nextSummary ?? '',
      memories: nextMemories,
      usage: { inputTokens: 100, outputTokens: 80, reasoningTokens: 10, costUsd: 0.00005, latencyMs: 5 },
    };
  };

  const ridgy = new RidgyMemory({
    config: { databaseUrl: TEST_DB_URL, consolidationInactivityMs: 15 * 60_000 },
    extractor: mockExtractor,
    embedder: flakyEmbedder,
    autoScheduleConsolidation: false,
  });

  try {
    await ridgy.migrate({ allowFallbackWithoutPgvector: false });

    // ── A. Multi-user isolation with identical entity names & overlapping content ──
    await ridgy.saveMemory('tenant_alpha', {
      content: 'Rick at Lynchburg Flooring quoted $4,200 for tenant Alpha secret hardwood job.',
      kind: 'event',
      durability: 'long_term',
      emotional_weight: 0.6,
      entities: [
        { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
        { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring dealer' },
      ],
      capturedAt: day0,
    });

    await ridgy.saveMemory('tenant_beta', {
      content: 'Rick at Lynchburg Flooring quoted $9,900 for tenant Beta tile remodel.',
      kind: 'event',
      durability: 'long_term',
      emotional_weight: 0.6,
      entities: [
        { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
        { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring dealer' },
      ],
      capturedAt: day0,
    });

    const alphaBriefing = await ridgy.getPassiveBriefing('tenant_alpha', { now: day0 });
    const betaBriefing = await ridgy.getPassiveBriefing('tenant_beta', { now: day0 });
    assert.ok(alphaBriefing.text.includes('$4,200') && !alphaBriefing.text.includes('$9,900'), 'alpha briefing leaked beta');
    assert.ok(betaBriefing.text.includes('$9,900') && !betaBriefing.text.includes('$4,200'), 'beta briefing leaked alpha');

    const alphaRecall = await ridgy.recallMemory('tenant_alpha', {
      query: 'Lynchburg Flooring Rick quote',
      entity: 'Rick',
      now: day0,
    });
    const betaRecall = await ridgy.recallMemory('tenant_beta', {
      query: 'Lynchburg Flooring Rick quote',
      entity: 'Rick',
      now: day0,
    });
    assert.ok(alphaRecall.story.every((s) => s.memory.user_id === 'tenant_alpha'), 'alpha recall leaked another tenant');
    assert.ok(betaRecall.story.every((s) => s.memory.user_id === 'tenant_beta'), 'beta recall leaked another tenant');
    assert.ok(!alphaRecall.briefing.includes('$9,900'));
    assert.ok(!betaRecall.briefing.includes('$4,200'));

    // Cross-tenant supersede attempt MUST NOT affect tenant_alpha
    await ridgy.saveMemory('tenant_beta', {
      content: 'Switched from $4,200 quote — Rick at Lynchburg Flooring revised hardwood job to $1,000.',
      kind: 'decision',
      durability: 'long_term',
      entities: [{ name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' }],
      supersedes_hint: 'tenant Alpha secret hardwood job $4,200',
      capturedAt: addDays(day0, 1),
    });
    const alphaMems = await ridgy.repo.getAllNonSupersededMemories('tenant_alpha', 50);
    assert.equal(alphaMems.length, 1, 'tenant_beta supersede must never touch tenant_alpha memories');
    assert.equal(alphaMems[0].is_superseded, false);

    // ── B. Partial-crash recovery during consolidation ──
    const conv = await ridgy.startConversation('tenant_crash', day0);
    await ridgy.addMessage(conv.id, 'user', 'We have 4 distinct things to remember today.', day0);
    await ridgy.addMessage(conv.id, 'assistant', 'Got all 4 noted.', day0);

    nextSummary = 'User shared 4 key project milestones for Q3.';
    nextMemories = [
      { content: 'Milestone 1: Launch v1 API gateway on June 10.', kind: 'goal', durability: 'long_term', emotional_weight: 0.4, emotion_label: 'neutral', certainty: 1, event_date: '2026-06-10', entities: [] },
      { content: 'Milestone 2: Hire backend engineer Sarah by June 20.', kind: 'goal', durability: 'long_term', emotional_weight: 0.5, emotion_label: 'excited', certainty: 1, event_date: '2026-06-20', entities: [{ name: 'Sarah', type: 'person', role: 'backend engineer' }] },
      { content: 'Milestone 3: Complete SOC2 audit prep by July 1.', kind: 'goal', durability: 'long_term', emotional_weight: 0.5, emotion_label: 'neutral', certainty: 1, event_date: '2026-07-01', entities: [] },
      { content: 'Milestone 4: Present roadmap to board on July 15.', kind: 'event', durability: 'long_term', emotional_weight: 0.6, emotion_label: 'excited', certainty: 1, event_date: '2026-07-15', entities: [] },
    ];

    // Fail on the 4th embed call (after Milestone 1 + Milestone 2 content + Sarah entity = 3 embeds, crashes on Milestone 3!)
    embedCalls = 0;
    failOnCall = 4;
    await assert.rejects(
      () => ridgy.consolidation.consolidateConversation(conv.id, 'manual', day0),
      /Simulated Ollama timeout/
    );

    // Messages must still be pending, and consolidation_runs must record the error
    const pendingAfterCrash = await ridgy.repo.getPendingMessages(conv.id);
    assert.equal(pendingAfterCrash.length, 2, 'messages must remain pending after mid-run crash');

    // Retry with embedder recovered: MUST dedupe Milestones 1 & 2, insert 3 & 4 -> exact total = 4
    failOnCall = null;
    const retryRes = await ridgy.consolidation.consolidateConversation(conv.id, 'manual', day0);
    assert.equal(retryRes.memoriesDeduped, 2, 'retry must dedupe already-persisted memories');
    assert.equal(retryRes.memoriesCreated, 2, 'retry must persist remaining 2 memories');
    const crashMems = await ridgy.repo.getMemoriesForConversation('tenant_crash', conv.id);
    assert.equal(crashMems.length, 4, 'exact total must be 4 with zero duplicates');

    // ── C. Strict idempotency: re-running consolidation on already-consolidated chat is a no-op ──
    const extractBefore = extractCount;
    const noopRes = await ridgy.consolidation.consolidateConversation(conv.id, 'manual', day0);
    assert.equal(noopRes.messagesProcessed, 0);
    assert.equal(noopRes.memoriesCreated, 0);
    assert.equal(extractCount, extractBefore, 'idempotent re-run must not invoke extractor LLM');

    // ── D. Re-opened conversation + empty summary guard + simulated `now` in idle sweep ──
    const day1 = addDays(day0, 1);
    await ridgy.addMessage(conv.id, 'user', 'One quick follow-up: thanks!', day1);
    await ridgy.addMessage(conv.id, 'assistant', 'Anytime!', day1);

    // Idle sweep 20 minutes after day1 (using simulated `now`, NOT Date.now())
    nextSummary = ''; // Extractor returns empty summary for small-talk follow-up
    nextMemories = [];
    const sweepTime = new Date(day1.getTime() + 20 * 60_000);
    const swept = await ridgy.consolidation.consolidateIdleConversations(sweepTime);
    assert.equal(swept.length, 1, 'idle sweep must respect passed simulated `now`');

    const convAfter = await ridgy.repo.getConversation(conv.id);
    assert.equal(
      convAfter?.summary,
      'User shared 4 key project milestones for Q3.',
      'empty summary on follow-up must NOT clobber existing conversation summary'
    );

    console.log('[Stress #4] OK: tenant isolation, crash recovery, idempotency, summary guard, simulated idle sweep');
  } finally {
    await ridgy.close();
  }
});
