/**
 * Ridgy Postgres + pgvector Repository (Multi-user scoped by user_id from Day 1).
 */

import type { Pool } from 'pg';
import type {
  ConsolidationTrigger,
  ConversationRow,
  DecayBand,
  EdgeRow,
  EdgeType,
  EntityRow,
  EntityType,
  ExtractionStatus,
  MemoryDurability,
  MemoryKind,
  MemoryRow,
  MemorySource,
  MessageRole,
  MessageRow,
  NodeType,
  RawEntityMention,
} from '../types.js';
import {
  cosineSimilarity,
  normalizeText,
  rolesCompatible,
} from '../engine/graph.js';
import { computeLiveStrength, DEFAULT_DECAY_CONFIG, type DecayConfig } from '../engine/salience.js';
import { detectPgvector, fromSqlVector, toSqlVector } from './pool.js';

function mapMemoryRow(row: Record<string, unknown>): MemoryRow {
  const eventDateRaw = row.event_date;
  let event_date: string | null = null;
  if (eventDateRaw instanceof Date) {
    event_date = eventDateRaw.toISOString().slice(0, 10);
  } else if (typeof eventDateRaw === 'string') {
    event_date = eventDateRaw.slice(0, 10);
  }

  const recallTsRaw = (row.recall_timestamps as unknown[]) ?? [];
  const recall_timestamps = recallTsRaw.map((t) => (t instanceof Date ? t : new Date(String(t))));

  return {
    id: String(row.id),
    user_id: String(row.user_id),
    conversation_id: row.conversation_id ? String(row.conversation_id) : null,
    source: row.source as MemorySource,
    content: String(row.content),
    kind: row.kind as MemoryKind,
    durability: row.durability as MemoryDurability,
    emotional_weight: Number(row.emotional_weight),
    emotion_label: String(row.emotion_label),
    certainty: Number(row.certainty),
    event_date,
    initial_strength: Number(row.initial_strength),
    cached_strength: Number(row.cached_strength),
    decay_band: row.decay_band as DecayBand,
    recall_count: Number(row.recall_count),
    recall_timestamps,
    last_recalled_at: row.last_recalled_at ? new Date(String(row.last_recalled_at)) : null,
    captured_at: new Date(String(row.captured_at)),
    is_superseded: Boolean(row.is_superseded),
    superseded_by: row.superseded_by ? String(row.superseded_by) : null,
    embedding: fromSqlVector(row.embedding),
  };
}

function mapEntityRow(row: Record<string, unknown>): EntityRow {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    canonical_name: String(row.canonical_name),
    normalized_name: String(row.normalized_name),
    entity_type: row.entity_type as EntityType,
    role: row.role ? String(row.role) : null,
    roles: Array.isArray(row.roles) ? row.roles.map(String) : [],
    aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    mention_count: Number(row.mention_count),
    first_seen_at: new Date(String(row.first_seen_at)),
    last_seen_at: new Date(String(row.last_seen_at)),
    embedding: fromSqlVector(row.embedding),
  };
}

function mapEdgeRow(row: Record<string, unknown>): EdgeRow {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    from_type: row.from_type as NodeType,
    from_id: String(row.from_id),
    to_type: row.to_type as NodeType,
    to_id: String(row.to_id),
    edge_type: row.edge_type as EdgeType,
    weight: Number(row.weight),
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    created_at: new Date(String(row.created_at)),
  };
}

export class MemoryRepository {
  private hasPgvectorCache: boolean | null = null;

  constructor(private readonly pool: Pool) {}

  async hasPgvector(): Promise<boolean> {
    if (this.hasPgvectorCache === null) {
      this.hasPgvectorCache = await detectPgvector(this.pool);
    }
    return this.hasPgvectorCache;
  }

  // ── Conversations & Messages ──────────────────────────────────────────────

  async createConversation(userId: string, startedAt?: Date): Promise<ConversationRow> {
    const ts = startedAt ?? new Date();
    const res = await this.pool.query(
      `INSERT INTO conversations (user_id, started_at, last_activity_at)
       VALUES ($1, $2, $2)
       RETURNING *`,
      [userId, ts]
    );
    return res.rows[0] as ConversationRow;
  }

  async getConversation(conversationId: string): Promise<ConversationRow | null> {
    const res = await this.pool.query(`SELECT * FROM conversations WHERE id = $1`, [conversationId]);
    return (res.rows[0] as ConversationRow) ?? null;
  }

  async addMessage(
    conversationId: string,
    role: MessageRole,
    content: string,
    createdAt?: Date
  ): Promise<MessageRow> {
    const ts = createdAt ?? new Date();
    const res = await this.pool.query(
      `INSERT INTO messages (conversation_id, role, content, created_at)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [conversationId, role, content, ts]
    );
    await this.pool.query(
      `UPDATE conversations
       SET last_activity_at = GREATEST(last_activity_at, $2),
           status = CASE WHEN status = 'consolidated' THEN 'active' ELSE status END
       WHERE id = $1`,
      [conversationId, ts]
    );
    return res.rows[0] as MessageRow;
  }

  async getPendingMessages(conversationId: string): Promise<MessageRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM messages
       WHERE conversation_id = $1 AND extraction_status = 'pending'
       ORDER BY created_at ASC`,
      [conversationId]
    );
    return res.rows as MessageRow[];
  }

  async markMessagesStatus(messageIds: string[], status: ExtractionStatus): Promise<void> {
    if (messageIds.length === 0) return;
    await this.pool.query(
      `UPDATE messages SET extraction_status = $2 WHERE id = ANY($1::uuid[])`,
      [messageIds, status]
    );
  }

  async completeConversationConsolidation(
    conversationId: string,
    summary: string | null
  ): Promise<void> {
    await this.pool.query(
      `UPDATE conversations
       SET status = 'consolidated',
           summary = COALESCE(NULLIF(TRIM($2), ''), summary),
           consolidated_at = NOW()
       WHERE id = $1`,
      [conversationId, summary]
    );
  }

  async getRecentConversations(
    userId: string,
    limit = 2,
    withinDays = 14,
    now: Date = new Date()
  ): Promise<ConversationRow[]> {
    const cutoff = new Date(now.getTime() - withinDays * 86_400_000);
    const res = await this.pool.query(
      `SELECT * FROM conversations
       WHERE user_id = $1
         AND last_activity_at >= $2
         AND last_activity_at <= $3
       ORDER BY last_activity_at DESC
       LIMIT $4`,
      [userId, cutoff, now, limit]
    );
    return res.rows as ConversationRow[];
  }

  async getRecentMessagesForConversation(
    conversationId: string,
    limit = 6
  ): Promise<MessageRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM messages
       WHERE conversation_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [conversationId, limit]
    );
    return (res.rows as MessageRow[]).reverse();
  }

  async getIdleActiveConversations(
    inactivityMs: number,
    now: Date = new Date()
  ): Promise<ConversationRow[]> {
    const cutoff = new Date(now.getTime() - inactivityMs);
    const res = await this.pool.query(
      `SELECT DISTINCT c.*
       FROM conversations c
       JOIN messages m ON m.conversation_id = c.id
       WHERE c.status = 'active'
         AND c.last_activity_at <= $1
         AND m.extraction_status = 'pending'
       ORDER BY c.last_activity_at ASC`,
      [cutoff]
    );
    return res.rows as ConversationRow[];
  }

  // ── Memories ──────────────────────────────────────────────────────────────

  async insertMemory(input: {
    userId: string;
    conversationId: string | null;
    source: MemorySource;
    content: string;
    kind: MemoryKind;
    durability: MemoryDurability;
    emotionalWeight: number;
    emotionLabel: string;
    certainty: number;
    eventDate: string | null;
    initialStrength: number;
    cachedStrength: number;
    decayBand: DecayBand;
    capturedAt: Date;
    embedding: number[] | null;
  }): Promise<MemoryRow> {
    const pgv = await this.hasPgvector();
    const res = await this.pool.query(
      `INSERT INTO memories (
         user_id, conversation_id, source, content, kind, durability,
         emotional_weight, emotion_label, certainty, event_date,
         initial_strength, cached_strength, decay_band, captured_at, embedding
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        input.userId,
        input.conversationId,
        input.source,
        input.content,
        input.kind,
        input.durability,
        input.emotionalWeight,
        input.emotionLabel,
        input.certainty,
        input.eventDate,
        input.initialStrength,
        input.cachedStrength,
        input.decayBand,
        input.capturedAt,
        toSqlVector(input.embedding, pgv),
      ]
    );
    return mapMemoryRow(res.rows[0]);
  }

  async getMemoriesByIds(userId: string, ids: string[]): Promise<MemoryRow[]> {
    if (ids.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM memories WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, ids]
    );
    return res.rows.map(mapMemoryRow);
  }

  async getMemoriesForConversation(userId: string, conversationId: string): Promise<MemoryRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM memories
       WHERE user_id = $1 AND conversation_id = $2
       ORDER BY captured_at ASC`,
      [userId, conversationId]
    );
    return res.rows.map(mapMemoryRow);
  }

  async getAllNonSupersededMemories(userId: string, limit = 250): Promise<MemoryRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM memories
       WHERE user_id = $1 AND is_superseded = FALSE
       ORDER BY cached_strength DESC, captured_at DESC
       LIMIT $2`,
      [userId, limit]
    );
    return res.rows.map(mapMemoryRow);
  }

  async getUpcomingEventMemories(
    userId: string,
    fromIso: string,
    toIso: string,
    limit = 25
  ): Promise<MemoryRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM memories
       WHERE user_id = $1
         AND is_superseded = FALSE
         AND event_date IS NOT NULL
         AND event_date >= $2::date
         AND event_date <= $3::date
       ORDER BY event_date ASC, cached_strength DESC
       LIMIT $4`,
      [userId, fromIso, toIso, limit]
    );
    return res.rows.map(mapMemoryRow);
  }

  async findMemoriesByVector(
    userId: string,
    queryEmbedding: number[],
    limit = 16,
    minSimilarity = 0.25
  ): Promise<Array<{ memory: MemoryRow; similarity: number }>> {
    const pgv = await this.hasPgvector();
    if (pgv) {
      const res = await this.pool.query(
        `SELECT *, 1 - (embedding <=> $2::vector) AS similarity
         FROM memories
         WHERE user_id = $1 AND embedding IS NOT NULL
         ORDER BY embedding <=> $2::vector ASC
         LIMIT $3`,
        [userId, toSqlVector(queryEmbedding, true), limit]
      );
      return res.rows
        .map((r) => ({ memory: mapMemoryRow(r), similarity: Number(r.similarity) }))
        .filter((x) => x.similarity >= minSimilarity);
    }

    // Fallback when pgvector extension is not installed yet
    const res = await this.pool.query(
      `SELECT * FROM memories WHERE user_id = $1 AND embedding IS NOT NULL`,
      [userId]
    );
    return res.rows
      .map(mapMemoryRow)
      .map((memory) => ({
        memory,
        similarity: cosineSimilarity(queryEmbedding, memory.embedding),
      }))
      .filter((x) => x.similarity >= minSimilarity)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }

  async findMemoriesByLexical(userId: string, query: string, limit = 16): Promise<MemoryRow[]> {
    const q = normalizeText(query);
    if (!q) return [];
    const tokens = q.split(/\s+/).filter((w) => w.length >= 2);
    if (tokens.length === 0) return [];

    const res = await this.pool.query(
      `SELECT * FROM memories
       WHERE user_id = $1 AND LOWER(content) LIKE $2
       ORDER BY cached_strength DESC
       LIMIT $3`,
      [userId, `%${q}%`, limit]
    );
    if (res.rows.length > 0 || tokens.length === 1) {
      return res.rows.map(mapMemoryRow);
    }

    // Multi-token AND match fallback
    const clauses = tokens.map((_, idx) => `LOWER(content) LIKE $${idx + 2}`).join(' AND ');
    const params: unknown[] = [userId, ...tokens.map((t) => `%${t}%`), limit];
    const multi = await this.pool.query(
      `SELECT * FROM memories
       WHERE user_id = $1 AND ${clauses}
       ORDER BY cached_strength DESC
       LIMIT $${tokens.length + 2}`,
      params
    );
    return multi.rows.map(mapMemoryRow);
  }

  async recordRecalls(
    userId: string,
    memoryIds: string[],
    now: Date = new Date(),
    cfg: DecayConfig = DEFAULT_DECAY_CONFIG
  ): Promise<void> {
    if (memoryIds.length === 0) return;
    const memories = await this.getMemoriesByIds(userId, memoryIds);
    for (const mem of memories) {
      const nextTimestamps = [...mem.recall_timestamps, now];
      const live = computeLiveStrength(
        { ...mem, recall_timestamps: nextTimestamps },
        now,
        cfg
      );
      await this.pool.query(
        `UPDATE memories
         SET recall_count = recall_count + 1,
             recall_timestamps = array_append(recall_timestamps, $3::timestamptz),
             last_recalled_at = $3::timestamptz,
             cached_strength = $4,
             decay_band = $5
         WHERE id = $1 AND user_id = $2`,
        [mem.id, userId, now, live.strength, live.status]
      );
    }
  }

  async markSuperseded(userId: string, olderMemoryId: string, newerMemoryId: string): Promise<void> {
    await this.pool.query(
      `UPDATE memories
       SET is_superseded = TRUE, superseded_by = $3
       WHERE id = $1 AND user_id = $2`,
      [olderMemoryId, userId, newerMemoryId]
    );
  }

  async refreshCachedStrengths(
    userId: string,
    now: Date = new Date(),
    cfg: DecayConfig = DEFAULT_DECAY_CONFIG
  ): Promise<number> {
    const res = await this.pool.query(
      `SELECT * FROM memories WHERE user_id = $1 AND is_superseded = FALSE`,
      [userId]
    );
    let updated = 0;
    for (const row of res.rows) {
      const mem = mapMemoryRow(row);
      const live = computeLiveStrength(mem, now, cfg);
      if (Math.abs(live.strength - mem.cached_strength) >= 0.005 || live.status !== mem.decay_band) {
        await this.pool.query(
          `UPDATE memories SET cached_strength = $2, decay_band = $3 WHERE id = $1`,
          [mem.id, live.strength, live.status]
        );
        updated++;
      }
    }
    return updated;
  }

  // ── Entities & `about` (memory_entities) ──────────────────────────────────

  async resolveAndUpsertEntity(
    userId: string,
    mention: RawEntityMention,
    embedding: number[] | null = null
  ): Promise<EntityRow> {
    const normName = normalizeText(mention.name);
    const cleanName = mention.name.trim();
    const cleanRole = mention.role?.trim() || null;

    const existing = await this.pool.query(
      `SELECT * FROM entities
       WHERE user_id = $1 AND normalized_name = $2 AND entity_type = $3
       ORDER BY first_seen_at ASC`,
      [userId, normName, mention.type]
    );

    const candidates = existing.rows.map(mapEntityRow);
    let match = candidates.find((c) => rolesCompatible(c.roles, cleanRole, mention.type));

    // For non-person entities (e.g. Ridgy as concept vs project), merge by normalized_name
    // across non-person types so the same project/org/concept doesn't split into two rows.
    if (!match && mention.type !== 'person') {
      const crossType = await this.pool.query(
        `SELECT * FROM entities
         WHERE user_id = $1 AND normalized_name = $2 AND entity_type <> 'person'
         ORDER BY mention_count DESC, first_seen_at ASC
         LIMIT 1`,
        [userId, normName]
      );
      if (crossType.rows[0]) {
        match = mapEntityRow(crossType.rows[0]);
      }
    }

    if (match) {
      const nextRoles = [...match.roles];
      if (cleanRole && !nextRoles.some((r) => normalizeText(r) === normalizeText(cleanRole))) {
        nextRoles.push(cleanRole);
      }
      const res = await this.pool.query(
        `UPDATE entities
         SET mention_count = mention_count + 1,
             last_seen_at = NOW(),
             role = COALESCE(role, $2),
             roles = $3
         WHERE id = $1
         RETURNING *`,
        [match.id, cleanRole, nextRoles]
      );
      return mapEntityRow(res.rows[0]);
    }

    const pgv = await this.hasPgvector();
    const res = await this.pool.query(
      `INSERT INTO entities (
         user_id, canonical_name, normalized_name, entity_type, role, roles, embedding
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        userId,
        cleanName,
        normName,
        mention.type,
        cleanRole,
        cleanRole ? [cleanRole] : [],
        toSqlVector(embedding, pgv),
      ]
    );
    return mapEntityRow(res.rows[0]);
  }

  async linkMemoryEntity(
    memoryId: string,
    entityId: string,
    mentionText: string,
    roleInMemory: string | null
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO memory_entities (memory_id, entity_id, mention_text, role_in_memory)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (memory_id, entity_id) DO NOTHING`,
      [memoryId, entityId, mentionText, roleInMemory]
    );
  }

  async getEntitiesForUser(userId: string): Promise<EntityRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM entities WHERE user_id = $1 ORDER BY mention_count DESC, canonical_name ASC`,
      [userId]
    );
    return res.rows.map(mapEntityRow);
  }

  async getEntitiesByIds(userId: string, ids: string[]): Promise<EntityRow[]> {
    if (ids.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM entities WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, ids]
    );
    return res.rows.map(mapEntityRow);
  }

  async getMemoryIdsForEntity(entityId: string): Promise<string[]> {
    const res = await this.pool.query<{ memory_id: string }>(
      `SELECT memory_id FROM memory_entities WHERE entity_id = $1`,
      [entityId]
    );
    return res.rows.map((r) => r.memory_id);
  }

  async getMemoryIdsForEntities(entityIds: string[]): Promise<Array<{ memory_id: string; entity_id: string }>> {
    if (entityIds.length === 0) return [];
    const res = await this.pool.query<{ memory_id: string; entity_id: string }>(
      `SELECT memory_id, entity_id FROM memory_entities WHERE entity_id = ANY($1::uuid[])`,
      [entityIds]
    );
    return res.rows;
  }

  // ── Typed Edges (`affiliated_with`, `follows_up`, `supersedes`, `caused_by`) ──

  async upsertEdge(input: {
    userId: string;
    fromType: NodeType;
    fromId: string;
    toType: NodeType;
    toId: string;
    edgeType: EdgeType;
    weight?: number;
    metadata?: Record<string, unknown>;
  }): Promise<boolean> {
    if (input.fromType === input.toType && input.fromId === input.toId) return false;
    const res = await this.pool.query(
      `INSERT INTO edges (user_id, from_type, from_id, to_type, to_id, edge_type, weight, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       ON CONFLICT (user_id, from_type, from_id, to_type, to_id, edge_type) DO NOTHING
       RETURNING id`,
      [
        input.userId,
        input.fromType,
        input.fromId,
        input.toType,
        input.toId,
        input.edgeType,
        input.weight ?? 1.0,
        JSON.stringify(input.metadata ?? {}),
      ]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getEdgesTouchingNodes(
    userId: string,
    nodeType: NodeType,
    nodeIds: string[]
  ): Promise<EdgeRow[]> {
    if (nodeIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM edges
       WHERE user_id = $1
         AND (
           (from_type = $2 AND from_id = ANY($3::uuid[]))
           OR (to_type = $2 AND to_id = ANY($3::uuid[]))
         )`,
      [userId, nodeType, nodeIds]
    );
    return res.rows.map(mapEdgeRow);
  }

  // ── Consolidation Runs Audit ──────────────────────────────────────────────

  async startConsolidationRun(
    conversationId: string,
    userId: string,
    trigger: ConsolidationTrigger
  ): Promise<string> {
    const res = await this.pool.query<{ id: string }>(
      `INSERT INTO consolidation_runs (conversation_id, user_id, trigger)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [conversationId, userId, trigger]
    );
    return res.rows[0].id;
  }

  async finishConsolidationRun(
    runId: string,
    stats: {
      messagesProcessed: number;
      memoriesCreated: number;
      memoriesDeduped: number;
      edgesCreated: number;
      costUsd: number;
      error?: string | null;
    }
  ): Promise<void> {
    await this.pool.query(
      `UPDATE consolidation_runs
       SET completed_at = NOW(),
           messages_processed = $2,
           memories_created = $3,
           memories_deduped = $4,
           edges_created = $5,
           cost_usd = $6,
           error = $7
       WHERE id = $1`,
      [
        runId,
        stats.messagesProcessed,
        stats.memoriesCreated,
        stats.memoriesDeduped,
        stats.edgesCreated,
        stats.costUsd,
        stats.error ?? null,
      ]
    );
  }
}
