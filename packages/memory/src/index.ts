/**
 * Ridgy Core Memory Package — Public Entry Point.
 */

import type { Pool } from 'pg';
import { loadConfig, type RidgyConfig } from './config.js';
import { createPool } from './db/pool.js';
import { runMigrations, type MigrateOptions, type MigrateResult } from './db/migrate.js';
import { MemoryRepository } from './db/repository.js';
import { createSubQExtractor, type ExtractorFn } from './engine/extractor.js';
import { createGemmaEmbedder, type EmbedFn } from './embeddings/gemma.js';
import { DEFAULT_DECAY_CONFIG, type DecayConfig } from './engine/salience.js';
import { buildPassiveBriefing, type PassiveBriefingOptions } from './services/briefing.js';
import {
  AGENT_MEMORY_TOOLS,
  executeRecallMemory,
  persistMemoryWithGraph,
} from './services/tools.js';
import { ConsolidationService } from './services/consolidation.js';
import type {
  ConsolidationResult,
  ConsolidationTrigger,
  ConversationRow,
  MessageRole,
  MessageRow,
  PassiveBriefingResult,
  RecallMemoryInput,
  RecallMemoryResult,
  SaveMemoryInput,
  SaveMemoryResult,
} from './types.js';

export interface RidgyMemoryOptions {
  config?: Partial<RidgyConfig>;
  pool?: Pool;
  extractor?: ExtractorFn;
  embedder?: EmbedFn;
  decayConfig?: DecayConfig;
  autoScheduleConsolidation?: boolean;
  onConsolidationError?: (conversationId: string, err: unknown) => void;
}

export class RidgyMemory {
  public readonly config: RidgyConfig;
  public readonly pool: Pool;
  public readonly repo: MemoryRepository;
  public readonly consolidation: ConsolidationService;
  private readonly embed: EmbedFn;
  private readonly decayCfg: DecayConfig;
  private readonly ownsPool: boolean;
  private readonly autoSchedule: boolean;

  constructor(options: RidgyMemoryOptions = {}) {
    this.config = loadConfig(options.config);
    this.ownsPool = !options.pool;
    this.pool = options.pool ?? createPool(this.config.databaseUrl);
    this.repo = new MemoryRepository(this.pool);
    this.decayCfg = options.decayConfig ?? DEFAULT_DECAY_CONFIG;
    this.autoSchedule = options.autoScheduleConsolidation ?? true;

    const extractor =
      options.extractor ??
      createSubQExtractor({
        apiKey: this.config.subqApiKey,
        model: this.config.subqModel,
        reasoningEffort: this.config.subqReasoningEffort,
      });

    this.embed =
      options.embedder ??
      createGemmaEmbedder({
        url: this.config.embeddingUrl,
        model: this.config.embeddingModel,
        dim: this.config.embeddingDim,
      });

    this.consolidation = new ConsolidationService(this.repo, extractor, this.embed, {
      inactivityMs: this.config.consolidationInactivityMs,
      decayConfig: this.decayCfg,
      onError: options.onConsolidationError,
    });
  }

  async migrate(options?: MigrateOptions): Promise<MigrateResult> {
    return runMigrations(this.pool, options);
  }

  async startConversation(userId: string, startedAt?: Date): Promise<ConversationRow> {
    return this.repo.createConversation(userId, startedAt);
  }

  async addMessage(
    conversationId: string,
    role: MessageRole,
    content: string,
    createdAt?: Date
  ): Promise<MessageRow> {
    const msg = await this.repo.addMessage(conversationId, role, content, createdAt);
    if (this.autoSchedule) {
      this.consolidation.scheduleInactivityConsolidation(conversationId);
    }
    return msg;
  }

  async endConversation(conversationId: string, now?: Date): Promise<ConsolidationResult> {
    return this.consolidation.consolidateConversation(conversationId, 'conversation_end', now);
  }

  async consolidateConversation(
    conversationId: string,
    trigger: ConsolidationTrigger = 'manual',
    now?: Date
  ): Promise<ConsolidationResult> {
    return this.consolidation.consolidateConversation(conversationId, trigger, now);
  }

  async consolidateIdleConversations(now?: Date): Promise<ConsolidationResult[]> {
    return this.consolidation.consolidateIdleConversations(now);
  }

  async getPassiveBriefing(
    userId: string,
    options?: PassiveBriefingOptions
  ): Promise<PassiveBriefingResult> {
    return buildPassiveBriefing(this.repo, userId, {
      decayConfig: this.decayCfg,
      ...options,
    });
  }

  async recallMemory(userId: string, input: RecallMemoryInput): Promise<RecallMemoryResult> {
    return executeRecallMemory(this.repo, this.embed, userId, input, this.decayCfg);
  }

  async saveMemory(userId: string, input: SaveMemoryInput): Promise<SaveMemoryResult> {
    return persistMemoryWithGraph(this.repo, this.embed, userId, input, {
      source: 'agent_tool',
      dedupeWithinConversation: true,
      decayConfig: this.decayCfg,
    });
  }

  async close(): Promise<void> {
    this.consolidation.cancelAllTimers();
    if (this.ownsPool) {
      await this.pool.end();
    }
  }
}

export { AGENT_MEMORY_TOOLS };
export * from './types.js';
export * from './config.js';
export * from './engine/salience.js';
export * from './engine/graph.js';
export * from './engine/prompt.js';
export * from './engine/extractor.js';
export * from './embeddings/gemma.js';
export * from './db/migrate.js';
export * from './db/repository.js';
export * from './services/briefing.js';
export * from './services/tools.js';
export * from './services/consolidation.js';
