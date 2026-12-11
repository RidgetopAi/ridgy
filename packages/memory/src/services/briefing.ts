/**
 * Ridgy Step 4 — Passive Start-of-Chat Briefing (300-500 words, zero LLM call at turn 1).
 * 4 fixed-cap, deduplicated slots (superseded memories excluded):
 *   1. Core Identity & Preferences (~80-120w, cap 6-8)
 *   2. Upcoming & Date-Driven (~50-80w, cap 3-5)
 *   3. Most Recent Context (~70-100w, last 1-2 conversation summaries)
 *   4. Top Active Memories (~120-180w, cap 6-8: strength + emotional reserve + open goals/decisions)
 */

import type { MemoryRow, PassiveBriefingResult } from '../types.js';
import type { MemoryRepository } from '../db/repository.js';
import {
  computeLiveStrength,
  DEFAULT_DECAY_CONFIG,
  parseIsoDateUtc,
  toIsoDateUtc,
  type DecayConfig,
} from '../engine/salience.js';

export interface PassiveBriefingOptions {
  now?: Date;
  maxWords?: number;
  decayConfig?: DecayConfig;
}

const MS_PER_DAY = 86_400_000;

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function formatRelativeDays(eventDate: string, now: Date): string {
  const evTs = parseIsoDateUtc(eventDate);
  const nowUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (evTs === null) return eventDate;
  const diff = Math.round((evTs - nowUtc) / MS_PER_DAY);
  if (diff < 0) return `${eventDate} (yesterday)`;
  if (diff === 0) return `${eventDate} (TODAY)`;
  if (diff === 1) return `${eventDate} (tomorrow)`;
  return `${eventDate} (in ${diff} days)`;
}

function truncateClean(text: string, maxChars: number): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > maxChars * 0.6 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[,;:\s]+$/, '')}…`;
}

function trimToWordBudget(sections: string[], maxWords: number): string {
  const joined = sections.filter(Boolean).join('\n\n').trim();
  if (countWords(joined) <= maxWords) return joined;

  // Trim line-by-line from the bottom (lowest-priority active items first) to stay cleanly under budget
  const lines = joined.split('\n');
  while (lines.length > 1 && countWords(lines.join('\n')) > maxWords) {
    lines.pop();
  }
  return lines.join('\n').trim();
}

export async function buildPassiveBriefing(
  repo: MemoryRepository,
  userId: string,
  options: PassiveBriefingOptions = {}
): Promise<PassiveBriefingResult> {
  const started = Date.now();
  const now = options.now ?? new Date();
  const maxWords = options.maxWords ?? 460;
  const decayCfg = options.decayConfig ?? DEFAULT_DECAY_CONFIG;

  const fromIso = toIsoDateUtc(new Date(now.getTime() - MS_PER_DAY));
  const toIso = toIsoDateUtc(new Date(now.getTime() + 30 * MS_PER_DAY));

  const [topMemories, upcomingEventMemories, recentConvs] = await Promise.all([
    repo.getAllNonSupersededMemories(userId, 250),
    repo.getUpcomingEventMemories(userId, fromIso, toIso, 25),
    repo.getRecentConversations(userId, 6, 14, now),
  ]);

  // Merge top memories with upcoming dated events so high memory counts never starve Slot 2
  const memMap = new Map<string, MemoryRow>();
  for (const m of topMemories) memMap.set(m.id, m);
  for (const m of upcomingEventMemories) memMap.set(m.id, m);
  const allMemories = Array.from(memMap.values());

  // Compute live wall-clock strength for every non-superseded memory
  const scored = allMemories.map((memory) => ({
    memory,
    live: computeLiveStrength(memory, now, decayCfg),
  }));

  const usedIds = new Set<string>();

  // ── Slot 1: Core Identity & Preferences (cap 7) ───────────────────────────
  const coreCandidates = scored
    .filter(
      ({ memory, live }) =>
        memory.durability === 'permanent' ||
        ((memory.kind === 'identity' ||
          memory.kind === 'preference' ||
          memory.kind === 'relationship') &&
          live.strength >= 0.55)
    )
    .sort((a, b) => b.live.strength - a.live.strength)
    .slice(0, 7);

  const core: MemoryRow[] = [];
  for (const item of coreCandidates) {
    usedIds.add(item.memory.id);
    core.push(item.memory);
  }

  // ── Slot 2: Upcoming & Date-Driven ([-1d, +30d], cap 5) ──────────────────
  const nowUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const upcomingCandidates = scored
    .filter(({ memory }) => {
      if (usedIds.has(memory.id) || !memory.event_date) return false;
      const evTs = parseIsoDateUtc(memory.event_date);
      if (evTs === null) return false;
      const diffDays = Math.round((evTs - nowUtc) / MS_PER_DAY);
      return diffDays >= -1 && diffDays <= 30;
    })
    .sort((a, b) => (a.memory.event_date ?? '').localeCompare(b.memory.event_date ?? ''))
    .slice(0, 5);

  const upcoming: MemoryRow[] = [];
  for (const item of upcomingCandidates) {
    usedIds.add(item.memory.id);
    upcoming.push(item.memory);
  }

  // ── Slot 3: Most Recent Context (last 1-2 conversations) ─────────────────
  const recentSummaries: Array<{
    conversationId: string;
    summary: string;
    lastActivityAt: Date;
  }> = [];

  for (const conv of recentConvs) {
    if (recentSummaries.length >= 2) break;
    if (conv.summary && conv.summary.trim()) {
      recentSummaries.push({
        conversationId: conv.id,
        summary: conv.summary.trim(),
        lastActivityAt: conv.last_activity_at,
      });
    } else if (conv.status === 'active') {
      // Unconsolidated fallback (active chats only): summarize last 2 user turns cleanly
      const msgs = await repo.getRecentMessagesForConversation(conv.id, 4);
      const userMsgs = msgs.filter((m) => m.role === 'user').slice(-2);
      if (userMsgs.length > 0) {
        const snippet = userMsgs
          .map((m) => truncateClean(m.content, 140))
          .join(' | ');
        recentSummaries.push({
          conversationId: conv.id,
          summary: `In-progress chat (not yet summarized): ${snippet}`,
          lastActivityAt: conv.last_activity_at,
        });
      }
    }
  }

  // ── Slot 4: Top Active Memories — Balanced Mix (cap 7) ───────────────────
  const remaining = scored.filter(({ memory }) => !usedIds.has(memory.id));
  const topActive: MemoryRow[] = [];
  const pick = (mem: MemoryRow) => {
    if (usedIds.has(mem.id) || topActive.length >= 7) return;
    usedIds.add(mem.id);
    topActive.push(mem);
  };

  // 4A. Top 3 by current Step 2 strength
  const byStrength = [...remaining]
    .filter(({ live }) => live.strength >= 0.45)
    .sort((a, b) => b.live.strength - a.live.strength)
    .slice(0, 3);
  for (const item of byStrength) pick(item.memory);

  // 4B. Emotional / High-Intensity Reserve (up to 2)
  const emotionalReserve = [...remaining]
    .filter(
      ({ memory, live }) =>
        !usedIds.has(memory.id) &&
        memory.emotional_weight >= 0.65 &&
        live.strength >= 0.35
    )
    .sort(
      (a, b) =>
        b.memory.emotional_weight * b.live.strength -
        a.memory.emotional_weight * a.live.strength
    )
    .slice(0, 2);
  for (const item of emotionalReserve) pick(item.memory);

  // 4C. Open Commitments / Goals / Decisions (up to 2)
  const openThreads = [...remaining]
    .filter(
      ({ memory, live }) =>
        !usedIds.has(memory.id) &&
        (memory.kind === 'goal' || memory.kind === 'decision') &&
        live.strength >= 0.45
    )
    .sort((a, b) => b.live.strength - a.live.strength)
    .slice(0, 2);
  for (const item of openThreads) pick(item.memory);

  // Fill any remaining room up to 7 with next highest strength active memories
  if (topActive.length < 7) {
    const extras = [...remaining]
      .filter(({ memory, live }) => !usedIds.has(memory.id) && live.strength >= 0.45)
      .sort((a, b) => b.live.strength - a.live.strength);
    for (const item of extras) {
      if (topActive.length >= 7) break;
      pick(item.memory);
    }
  }

  // ── Render Natural Sidekick Briefing ─────────────────────────────────────
  const sections: string[] = [];

  if (core.length > 0) {
    sections.push(
      ['## Core Identity & Preferences', ...core.map((m) => `- ${m.content}`)].join('\n')
    );
  }

  if (upcoming.length > 0) {
    sections.push(
      [
        '## Upcoming & Date-Driven',
        ...upcoming.map((m) => `- [${formatRelativeDays(m.event_date!, now)}] ${m.content}`),
      ].join('\n')
    );
  }

  if (recentSummaries.length > 0) {
    sections.push(
      [
        '## Most Recent Context',
        ...recentSummaries.map((s) => `- ${s.summary}`),
      ].join('\n')
    );
  }

  if (topActive.length > 0) {
    sections.push(
      [
        '## Top Active Memories',
        ...topActive.map((m) => {
          const tone =
            m.emotional_weight >= 0.65 && m.emotion_label !== 'neutral'
              ? ` [tone: ${m.emotion_label}]`
              : '';
          return `- ${m.content}${tone}`;
        }),
      ].join('\n')
    );
  }

  const text =
    sections.length > 0
      ? trimToWordBudget(sections, maxWords)
      : 'No prior memories stored yet for this user.';

  return {
    text,
    wordCount: countWords(text),
    slots: { core, upcoming, recentSummaries, topActive },
    latencyMs: Date.now() - started,
  };
}
