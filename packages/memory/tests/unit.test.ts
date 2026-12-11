import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInitialSalience, computeStrengthAt } from '../src/engine/salience.js';
import {
  isIdentityEnrichment,
  isSelfEntity,
  rolesCompatible,
  shouldSkipEntity,
  shouldSupersede,
} from '../src/engine/graph.js';
import { parseExtractionJson } from '../src/engine/extractor.js';

test('Step 1: parseExtractionJson strips fences and validates fields', () => {
  const raw = '```json\n{"conversation_summary":"Discussed flooring quote with Rick.","memories":[{"content":"Rick at Lynchburg Flooring quoted $4,200","kind":"event","durability":"short_term","emotional_weight":0.3,"emotion_label":"neutral","certainty":0.95,"event_date":"2026-12-10","entities":[{"name":"Rick","type":"person","role":"Lynchburg Flooring dealer"}]}]}\n```';
  const parsed = parseExtractionJson(raw);
  assert.equal(parsed.conversation_summary, 'Discussed flooring quote with Rick.');
  assert.equal(parsed.memories.length, 1);
  assert.equal(parsed.memories[0].event_date, '2026-12-10');
  assert.equal(parsed.memories[0].entities[0].role, 'Lynchburg Flooring dealer');
});

test('Step 2: permanent rests near 0.60, future event holds & bumps, post-event fades fast', () => {
  const perm = computeStrengthAt(
    {
      durability: 'permanent',
      kind: 'identity',
      emotional_weight: 0.2,
      certainty: 1.0,
      referenceDate: '2026-12-01',
    },
    3650
  );
  assert.ok(perm.strength >= 0.59 && perm.strength <= 0.62, `expected ~0.60, got ${perm.strength}`);
  assert.equal(perm.status, 'active');

  const futureEv = {
    durability: 'short_term' as const,
    kind: 'event' as const,
    emotional_weight: 0.25,
    certainty: 1.0,
    referenceDate: '2026-12-01',
    event_date: '2026-12-20',
  };
  const beforeUrgency = computeStrengthAt(futureEv, 5); // 14d before
  const insideUrgency = computeStrengthAt(futureEv, 17); // 2d before
  const afterEvent = computeStrengthAt(futureEv, 35); // 16d after

  assert.equal(beforeUrgency.phase, 'upcoming');
  assert.ok(insideUrgency.strength > beforeUrgency.strength, 'expected urgency bump inside 7d window');
  assert.equal(afterEvent.phase, 'post_event');
  assert.equal(afterEvent.status, 'dormant');
});

test('Step 2: emotion lift activates above 0.35 and spaced repetition extends strength', () => {
  const routine = computeInitialSalience({ durability: 'long_term', emotional_weight: 0.2 });
  const intense = computeInitialSalience({ durability: 'long_term', emotional_weight: 0.85 });
  assert.equal(routine.breakdown.emotionBonus, 0);
  assert.ok(intense.s0 > routine.s0 + 0.25);

  const mem = { durability: 'long_term' as const, emotional_weight: 0.3, referenceDate: '2026-01-01' };
  const unrecalled = computeStrengthAt(mem, 180, undefined, []);
  const recalled = computeStrengthAt(mem, 180, undefined, [30, 90]);
  assert.ok(recalled.strength > unrecalled.strength + 0.25);
});

test('Step 3: entity disambiguation splits 2 Ricks, merges missing role, skips self hubs', () => {
  assert.equal(isSelfEntity({ name: 'User', type: 'person', role: 'user' }), true);
  assert.equal(shouldSkipEntity({ name: 'Brian', type: 'person', role: 'person' }, ['brian']), true);
  assert.equal(shouldSkipEntity({ name: 'Rick', type: 'person', role: 'dealer' }, ['brian']), false);
  assert.equal(rolesCompatible(['Lynchburg Flooring dealer'], 'brother-in-law', 'person'), false);
  assert.equal(rolesCompatible(['wife'], null, 'person'), true);
  assert.equal(rolesCompatible(['Lynchburg Flooring dealer'], 'Lynchburg Flooring rep', 'person'), true);
});

test('Step 3: isIdentityEnrichment supersedes thinner identity stub with richer update', () => {
  const t1 = new Date('2026-12-04T23:37:00Z');
  const t2 = new Date('2026-12-04T23:58:00Z');
  assert.equal(
    isIdentityEnrichment(
      {
        kind: 'identity',
        content: 'Brian is a Flooring Sales Rep at Elias Wilf, built RidgetopAI and the Ridgy harness/memory with Google Neon.',
        captured_at: t2,
      },
      {
        kind: 'identity',
        content: 'User is Brian. Works as a Flooring Sales Rep by day. With Google Neon he built the Ridgy harness and memory system.',
        captured_at: t1,
      },
      0.84
    ),
    true
  );
  assert.equal(
    isIdentityEnrichment(
      { kind: 'identity', content: 'Brian enjoys woodworking on weekends.', captured_at: t2 },
      { kind: 'identity', content: 'Brian works as a Flooring Sales Rep at Elias Wilf.', captured_at: t1 },
      0.32
    ),
    false
  );
});

test('Step 3: shouldSupersede updates non-permanent topic and protects unrelated permanent identity', () => {
  const t1 = new Date('2026-12-01T10:00:00Z');
  const t2 = new Date('2026-12-05T10:00:00Z');

  assert.equal(
    shouldSupersede(
      { content: 'Switched from SQLite to Postgres for Ridgy memory storage', conversation_id: 'c2', captured_at: t2 },
      { content: 'Using SQLite for Ridgy memory storage prototype', durability: 'long_term', conversation_id: 'c1', captured_at: t1 }
    ),
    true
  );

  assert.equal(
    shouldSupersede(
      { content: 'Switched from SQLite to Postgres for Ridgy memory storage', conversation_id: 'c2', captured_at: t2 },
      { content: 'Brian lives in Virginia and builds Ridgy memory tools', durability: 'permanent', conversation_id: 'c1', captured_at: t1 }
    ),
    false
  );
});
