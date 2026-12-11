import type { Mrp } from '@ridgy/shared';

export interface CompactionPlan {
  shouldCompact: boolean;
  /** The oldest N MRPs to fold into thread.summary (empty if shouldCompact=false) */
  batchToCompact: Mrp[];
  /** New summaryThroughSeq after compaction */
  nextSummaryThroughSeq: number;
  /** Remaining verbatim MRPs to send to the LLM */
  verbatimTail: Mrp[];
}

/**
 * Prompt-Cache-Friendly Batched Rolling Thread Compaction.
 *
 * CRITICAL COST INVARIANT:
 * - Never rewrite `thread.summary` on every turn (that busts the LLM prefix cache).
 * - Let the verbatim tail grow from `windowSize` (N) up to `2 * windowSize` (2N)
 *   so the prompt prefix (`systemPrompt + passiveBriefing + thread.summary`) stays
 *   byte-identical across N consecutive turns.
 * - Only when uncompacted MRPs reach `>= 2 * windowSize`, batch-compact the oldest
 *   `windowSize` MRPs into `thread.summary` and advance `summaryThroughSeq`.
 */
export function planBatchedCompaction(
  allMrps: Mrp[],
  summaryThroughSeq: number,
  windowSize: number
): CompactionPlan {
  const n = Math.max(1, windowSize);
  const uncompacted = allMrps
    .filter((m) => m.seq > summaryThroughSeq)
    .sort((a, b) => a.seq - b.seq);

  if (uncompacted.length < 2 * n) {
    return {
      shouldCompact: false,
      batchToCompact: [],
      nextSummaryThroughSeq: summaryThroughSeq,
      verbatimTail: uncompacted,
    };
  }

  const batchToCompact = uncompacted.slice(0, n);
  const verbatimTail = uncompacted.slice(n);
  const nextSummaryThroughSeq = batchToCompact[batchToCompact.length - 1].seq;

  return {
    shouldCompact: true,
    batchToCompact,
    nextSummaryThroughSeq,
    verbatimTail,
  };
}

export function formatCompactionPrompt(
  existingSummary: string | null,
  batch: Mrp[]
): string {
  const turns = batch
    .map(
      (m) =>
        `[Turn #${m.seq}]\nUser: ${m.userText}\nAssistant: ${m.assistantText}` +
        (m.reports.length > 0
          ? `\nReports created: ${m.reports.map((r) => r.title).join(', ')}`
          : '')
    )
    .join('\n\n');

  return [
    'Update the rolling thread summary by incorporating the batch of turns below.',
    'Keep it concise, factual, and structured (key decisions, facts, open items, preferences).',
    'Preserve important specifics (names, numbers, dates, file paths) and drop chit-chat.',
    '',
    existingSummary ? `EXISTING SUMMARY:\n${existingSummary}\n` : 'EXISTING SUMMARY: (none)\n',
    `NEW TURNS TO FOLD IN:\n${turns}`,
    '',
    'Return ONLY the updated concise summary (no preamble).',
  ].join('\n');
}

export function fallbackDeterministicSummary(
  existingSummary: string | null,
  batch: Mrp[]
): string {
  const lines = batch.map(
    (m) =>
      `- (#${m.seq}) User: ${m.userText.slice(0, 120).replace(/\s+/g, ' ')} -> Assistant: ${m.assistantText.slice(0, 140).replace(/\s+/g, ' ')}`
  );
  const prefix = existingSummary ? `${existingSummary.trim()}\n` : '';
  return `${prefix}${lines.join('\n')}`.slice(0, 4000);
}
