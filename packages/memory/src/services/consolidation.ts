/**
 * Ridgy Step 4 — Squire-Style Consolidation / Sleep Loop.
 * Triggers:
 *   1. 15-minute inactivity debounce on active conversations (reset on each new message)
 *   2. Explicit conversation end / new chat
 *   3. Manual trigger (CLI / API / cron sweep)
 */

import type { ConsolidationResult, ConsolidationTrigger } from '../types.js';
import type { MemoryRepository } from '../db/repository.js';
import type { ExtractorFn } from '../engine/extractor.js';
import type { EmbedFn } from '../embeddings/gemma.js';
import { DEFAULT_DECAY_CONFIG, toIsoDateUtc, type DecayConfig } from '../engine/salience.js';
import { persistMemoryWithGraph } from './tools.js';

export interface ConsolidationOptions {
  inactivityMs?: number;
  decayConfig?: DecayConfig;
  onError?: (conversationId: string, err: unknown) => void;
}

export class ConsolidationService {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inFlight = new Set<string>();
  private readonly inactivityMs: number;
  private readonly decayCfg: DecayConfig;
  private readonly onError?: (conversationId: string, err: unknown) => void;

  constructor(
    private readonly repo: MemoryRepository,
    private readonly extract: ExtractorFn,
    private readonly embed: EmbedFn,
    options: ConsolidationOptions = {}
  ) {
    this.inactivityMs = options.inactivityMs ?? 15 * 60 * 1000;
    this.decayCfg = options.decayConfig ?? DEFAULT_DECAY_CONFIG;
    this.onError = options.onError;
  }

  /**
   * Reset the 15-minute inactivity debounce timer for a conversation (Squire AutoSleep pattern).
   */
  scheduleInactivityConsolidation(conversationId: string): void {
    const existing = this.timers.get(conversationId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.timers.delete(conversationId);
      this.consolidateConversation(conversationId, 'inactivity_15m').catch((err) => {
        if (this.onError) this.onError(conversationId, err);
      });
    }, this.inactivityMs);

    // Do not keep Node process alive solely for an idle sleep timer
    timer.unref?.();
    this.timers.set(conversationId, timer);
  }

  cancelTimer(conversationId: string): void {
    const existing = this.timers.get(conversationId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(conversationId);
    }
  }

  cancelAllTimers(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /**
   * Consolidate a single conversation:
   *  - Reads ALL pending messages (both user AND assistant)
   *  - Passes already-saved `agent_tool` memories as dedupe hints
   *  - Runs 1 LLM call (Step 1 subq-savant-1.4-low + Prompt v2.1)
   *  - Persists memories with Step 2 salience, Gemma 768d embedding, and Step 3 graph edges
   *  - Refreshes cached strengths and saves conversations.summary for Passive Briefing Slot 3
   */
  async consolidateConversation(
    conversationId: string,
    trigger: ConsolidationTrigger = 'manual',
    now: Date = new Date()
  ): Promise<ConsolidationResult> {
    this.cancelTimer(conversationId);

    if (this.inFlight.has(conversationId)) {
      return {
        conversationId,
        trigger,
        messagesProcessed: 0,
        memoriesCreated: 0,
        memoriesDeduped: 0,
        edgesCreated: 0,
        summary: null,
        costUsd: 0,
      };
    }

    this.inFlight.add(conversationId);
    let runId: string | null = null;

    try {
      const conv = await this.repo.getConversation(conversationId);
      if (!conv) throw new Error(`Conversation not found: ${conversationId}`);

      const pending = await this.repo.getPendingMessages(conversationId);
      if (pending.length === 0) {
        return {
          conversationId,
          trigger,
          messagesProcessed: 0,
          memoriesCreated: 0,
          memoriesDeduped: 0,
          edgesCreated: 0,
          summary: conv.summary,
          costUsd: 0,
        };
      }

      runId = await this.repo.startConsolidationRun(conversationId, conv.user_id, trigger);

      const alreadySaved = await this.repo.getMemoriesForConversation(conv.user_id, conversationId);
      const extraction = await this.extract({
        turns: pending.map((m) => ({ role: m.role, content: m.content })),
        referenceDate: toIsoDateUtc(now),
        alreadySavedContents: alreadySaved.map((m) => m.content),
      });

      const msgIds = pending.map((m) => m.id);
      let memoriesCreated = 0;
      let memoriesDeduped = 0;
      let edgesCreated = 0;

      if (extraction.memories.length === 0) {
        await this.repo.markMessagesStatus(msgIds, 'skipped');
      } else {
        for (const mem of extraction.memories) {
          const saved = await persistMemoryWithGraph(
            this.repo,
            this.embed,
            conv.user_id,
            {
              content: mem.content,
              kind: mem.kind,
              durability: mem.durability,
              emotional_weight: mem.emotional_weight,
              emotion_label: mem.emotion_label,
              certainty: mem.certainty,
              event_date: mem.event_date,
              entities: mem.entities,
              conversationId,
              capturedAt: now,
            },
            {
              source: 'consolidation',
              dedupeWithinConversation: true,
              decayConfig: this.decayCfg,
            }
          );

          if (saved.deduped) {
            memoriesDeduped++;
          } else {
            memoriesCreated++;
            edgesCreated += saved.edgesCreated;
          }
        }
        await this.repo.markMessagesStatus(msgIds, 'extracted');
      }

      await this.repo.completeConversationConsolidation(
        conversationId,
        extraction.conversation_summary
      );
      await this.repo.refreshCachedStrengths(conv.user_id, now, this.decayCfg);

      await this.repo.finishConsolidationRun(runId, {
        messagesProcessed: pending.length,
        memoriesCreated,
        memoriesDeduped,
        edgesCreated,
        costUsd: extraction.usage.costUsd,
      });

      return {
        conversationId,
        trigger,
        messagesProcessed: pending.length,
        memoriesCreated,
        memoriesDeduped,
        edgesCreated,
        summary: extraction.conversation_summary,
        costUsd: extraction.usage.costUsd,
      };
    } catch (err) {
      if (runId) {
        await this.repo.finishConsolidationRun(runId, {
          messagesProcessed: 0,
          memoriesCreated: 0,
          memoriesDeduped: 0,
          edgesCreated: 0,
          costUsd: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    } finally {
      this.inFlight.delete(conversationId);
    }
  }

  /**
   * Sweep any active conversations idle past the 15-minute threshold (e.g. after process restart).
   */
  async consolidateIdleConversations(now: Date = new Date()): Promise<ConsolidationResult[]> {
    const idle = await this.repo.getIdleActiveConversations(this.inactivityMs, now);
    const results: ConsolidationResult[] = [];
    for (const conv of idle) {
      results.push(await this.consolidateConversation(conv.id, 'inactivity_15m', now));
    }
    return results;
  }
}
