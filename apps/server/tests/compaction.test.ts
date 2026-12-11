import test from 'node:test';
import assert from 'node:assert/strict';
import type { Mrp } from '@ridgy/shared';
import { planBatchedCompaction } from '../src/agent/compaction.js';

function makeMrps(count: number): Mrp[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `mrp-${i + 1}`,
    threadId: 'thread-1',
    seq: i + 1,
    userText: `User turn ${i + 1}`,
    assistantText: `Assistant turn ${i + 1}`,
    reports: [],
    saved: false,
    savedNote: null,
    model: 'gemini-4-hydrogen',
    modelTier: 'hydrogen',
    createdAt: new Date(2026, 11, 11, 12, i).toISOString(),
  }));
}

test('Cache-friendly batched compaction: does NOT compact while uncompacted < 2N (keeps prefix cache hot)', () => {
  const N = 4;
  for (let count = 1; count < 2 * N; count++) {
    const plan = planBatchedCompaction(makeMrps(count), 0, N);
    assert.equal(plan.shouldCompact, false, `Should not compact at count=${count} (2N=${2 * N})`);
    assert.equal(plan.batchToCompact.length, 0);
    assert.equal(plan.nextSummaryThroughSeq, 0);
    assert.equal(plan.verbatimTail.length, count);
  }
});

test('Cache-friendly batched compaction: compacts oldest N at 2N and leaves newest N verbatim', () => {
  const N = 4;
  const mrps = makeMrps(8);
  const plan = planBatchedCompaction(mrps, 0, N);

  assert.equal(plan.shouldCompact, true);
  assert.deepEqual(
    plan.batchToCompact.map((m) => m.seq),
    [1, 2, 3, 4]
  );
  assert.equal(plan.nextSummaryThroughSeq, 4);
  assert.deepEqual(
    plan.verbatimTail.map((m) => m.seq),
    [5, 6, 7, 8]
  );

  // Next 3 turns (seqs 9, 10, 11) must NOT compact again (uncompacted = 5, 6, 7 < 8)
  const planAfter11 = planBatchedCompaction(makeMrps(11), 4, N);
  assert.equal(planAfter11.shouldCompact, false);
  assert.equal(planAfter11.verbatimTail.length, 7);

  // At seq 12 (uncompacted = 8 == 2N), compacts seqs 5..8 and advances summaryThroughSeq to 8
  const planAfter12 = planBatchedCompaction(makeMrps(12), 4, N);
  assert.equal(planAfter12.shouldCompact, true);
  assert.deepEqual(
    planAfter12.batchToCompact.map((m) => m.seq),
    [5, 6, 7, 8]
  );
  assert.equal(planAfter12.nextSummaryThroughSeq, 8);
  assert.deepEqual(
    planAfter12.verbatimTail.map((m) => m.seq),
    [9, 10, 11, 12]
  );
});
