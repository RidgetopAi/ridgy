import type { Pool } from 'pg';
import {
  RidgyMemory,
  type ConsolidationResult,
  type EmbedFn,
  type ExtractorFn,
  type RecallMemoryInput,
  type RecallMemoryResult,
  type SaveMemoryInput,
  type SaveMemoryResult,
} from '@ridgy/memory';
import type { MemoryBriefingResponse } from '@ridgy/shared';
import type { ServerConfig } from '../../config/env.js';

export interface MemoryServiceOptions {
  pool: Pool;
  config: ServerConfig;
  extractor?: ExtractorFn;
  embedder?: EmbedFn;
  autoScheduleConsolidation?: boolean;
}

/**
 * Thin modular-monolith adapter over @ridgy/memory.
 * Owns Passive Briefing, recall_memory, save_memory, and AutoSleep consolidation.
 */
export class MemoryService {
  public readonly engine: RidgyMemory;

  constructor(options: MemoryServiceOptions) {
    this.engine = new RidgyMemory({
      pool: options.pool,
      config: {
        databaseUrl: options.config.databaseUrl,
        embeddingUrl: options.config.embeddingUrl,
        embeddingModel: options.config.embeddingModel,
        subqApiKey: options.config.subqApiKey,
        consolidationInactivityMs: options.config.consolidationInactivityMs,
      },
      extractor: options.extractor,
      embedder: options.embedder,
      autoScheduleConsolidation: options.autoScheduleConsolidation ?? true,
      onConsolidationError: (convId, err) => {
        console.warn(`[memory] AutoSleep consolidation failed for ${convId}:`, err);
      },
    });
  }

  async ensureConversation(userId: string, existingConversationId?: string | null): Promise<string> {
    if (existingConversationId) return existingConversationId;
    const conv = await this.engine.startConversation(userId);
    return conv.id;
  }

  async recordTurn(
    conversationId: string,
    userText: string,
    assistantText: string
  ): Promise<void> {
    await this.engine.addMessage(conversationId, 'user', userText);
    if (assistantText.trim()) {
      await this.engine.addMessage(conversationId, 'assistant', assistantText);
    }
  }

  async getPassiveBriefing(userId: string): Promise<MemoryBriefingResponse> {
    const res = await this.engine.getPassiveBriefing(userId);
    return {
      text: res.text,
      tokenEstimate: Math.ceil(res.wordCount * 1.3),
      counts: {
        active: res.slots.topActive.length,
        upcoming: res.slots.upcoming.length,
        identity: res.slots.core.length,
        entities: res.slots.recentSummaries.length,
      },
    };
  }

  async recallMemory(userId: string, input: RecallMemoryInput): Promise<RecallMemoryResult> {
    return this.engine.recallMemory(userId, input);
  }

  async saveMemory(userId: string, input: SaveMemoryInput): Promise<SaveMemoryResult> {
    return this.engine.saveMemory(userId, input);
  }

  async consolidateConversation(conversationId: string): Promise<ConsolidationResult> {
    return this.engine.consolidateConversation(conversationId, 'manual');
  }

  async close(): Promise<void> {
    await this.engine.close();
  }
}
