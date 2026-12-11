/**
 * Ridgy Step 4 — Native Agent Tool Surface: `recall_memory` & `save_memory`.
 * Plus incremental Step 3 entity resolution & 5-typed-edge wiring.
 */

import type {
  EntityRow,
  EntityType,
  MemoryDurability,
  MemoryKind,
  MemoryRow,
  MemorySource,
  RawEntityMention,
  RecallMemoryInput,
  RecallMemoryResult,
  RecallStoryItem,
  SaveMemoryInput,
  SaveMemoryResult,
} from '../types.js';
import type { MemoryRepository } from '../db/repository.js';
import type { EmbedFn } from '../embeddings/gemma.js';
import {
  computeInitialSalience,
  computeLiveStrength,
  DEFAULT_DECAY_CONFIG,
  toIsoDateUtc,
  type DecayConfig,
} from '../engine/salience.js';
import {
  cosineSimilarity,
  formatStoryBriefing,
  isIdentityEnrichment,
  normalizeText,
  shouldSkipEntity,
  shouldSupersede,
  SUPERSEDE_RE,
} from '../engine/graph.js';

/**
 * Provider-agnostic tool definitions ready to pass to any LLM (OpenAI / Anthropic / Gemini).
 */
export const AGENT_MEMORY_TOOLS = [
  {
    name: 'recall_memory',
    description:
      'Recall connected memories and chronological story context about a person, organization, project, event, or topic — including older dormant memories from months ago. Use whenever the user references something from the past not already in the start-of-chat briefing.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'What to recall (e.g. "Lynchburg Flooring", "Rick quote", "dentist appointment")',
        },
        entity: {
          type: 'string',
          description: 'Optional specific person, place, organization, or project name to anchor recall',
        },
        timeframe: {
          type: 'string',
          description: 'Optional rough timeframe hint (e.g. "last month", "2026")',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'save_memory',
    description:
      'Immediately save an important memory during conversation. Call this when (1) the user explicitly asks you to remember something, OR (2) a significant real-time event happens that should not wait for post-conversation consolidation (major life news, explicit preference change/correction, urgent commitment/deadline). Keep each call ATOMIC: 1-2 sentences covering ONE fact, preference, or dated event. Never bundle multiple trips/dates/topics into one paragraph — either make separate calls or let background consolidation handle multi-fact chats.',
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'Concise, atomic 1-2 sentence standalone memory statement (one fact or one dated event per call)',
        },
        kind: {
          type: 'string',
          enum: ['fact', 'event', 'decision', 'preference', 'goal', 'relationship', 'feeling', 'identity'],
        },
        durability: {
          type: 'string',
          enum: ['permanent', 'long_term', 'short_term', 'ephemeral'],
        },
        emotional_weight: {
          type: 'number',
          description: '0.0 (routine) to 1.0 (major life event)',
        },
        emotion_label: {
          type: 'string',
          description: 'e.g. neutral, excited, proud, relieved, stressed, anxious, frustrated, sad, grateful, angry',
        },
        event_date: {
          type: 'string',
          description: 'Optional YYYY-MM-DD date ONLY for a specific scheduled event or deadline. NEVER set this to today\'s capture date unless the event itself literally happens today.',
        },
        entities: {
          type: 'array',
          description: 'Key people, orgs, places, or projects mentioned (do NOT include the user themselves)',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              type: {
                type: 'string',
                enum: ['person', 'organization', 'place', 'project', 'thing', 'concept'],
              },
              role: { type: 'string' },
            },
            required: ['name', 'type'],
          },
        },
        supersedes_hint: {
          type: 'string',
          description: 'Optional short phrase naming an older fact/decision this explicitly replaces',
        },
      },
      required: ['content'],
    },
  },
] as const;

export interface PersistMemoryOptions {
  source: MemorySource;
  dedupeWithinConversation?: boolean;
  dedupeSimilarityThreshold?: number;
  decayConfig?: DecayConfig;
}

const VALID_KINDS = new Set<MemoryKind>([
  'fact',
  'event',
  'decision',
  'preference',
  'goal',
  'relationship',
  'feeling',
  'identity',
]);

const KIND_SYNONYMS: Record<string, MemoryKind> = {
  plan: 'event',
  plans: 'event',
  trip: 'event',
  travel: 'event',
  schedule: 'event',
  appointment: 'event',
  meeting: 'event',
  milestone: 'event',
  deadline: 'event',
  commitment: 'goal',
  project: 'goal',
  task: 'goal',
  update: 'fact',
  work: 'fact',
  family: 'relationship',
  person: 'relationship',
  emotion: 'feeling',
  mood: 'feeling',
  taste: 'preference',
  style: 'preference',
  bio: 'identity',
  profile: 'identity',
};

const VALID_DURABILITIES = new Set<MemoryDurability>([
  'permanent',
  'long_term',
  'short_term',
  'ephemeral',
]);

const VALID_ENTITY_TYPES = new Set<EntityType>([
  'person',
  'organization',
  'place',
  'project',
  'thing',
  'concept',
]);

const ENTITY_TYPE_SYNONYMS: Record<string, EntityType> = {
  company: 'organization',
  org: 'organization',
  business: 'organization',
  vendor: 'organization',
  dealer: 'organization',
  city: 'place',
  state: 'place',
  location: 'place',
  country: 'place',
  software: 'thing',
  tool: 'thing',
  system: 'thing',
  app: 'thing',
  product: 'thing',
  crm: 'thing',
  people: 'person',
  family: 'person',
};

function normalizeKind(raw: unknown): MemoryKind {
  const s = String(raw ?? '').trim().toLowerCase();
  if (VALID_KINDS.has(s as MemoryKind)) return s as MemoryKind;
  if (s in KIND_SYNONYMS) return KIND_SYNONYMS[s];
  return 'fact';
}

function normalizeDurability(raw: unknown): MemoryDurability {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (VALID_DURABILITIES.has(s as MemoryDurability)) return s as MemoryDurability;
  if (s === 'short' || s === 'temporary') return 'short_term';
  if (s === 'long') return 'long_term';
  return 'long_term';
}

function normalizeEntityType(raw: unknown): EntityType {
  const s = String(raw ?? '').trim().toLowerCase();
  if (VALID_ENTITY_TYPES.has(s as EntityType)) return s as EntityType;
  if (s in ENTITY_TYPE_SYNONYMS) return ENTITY_TYPE_SYNONYMS[s];
  return 'concept';
}

function normalizeEventDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

const EXPLICIT_TODAY_RE = /\b(today|tonight|this morning|this afternoon|this evening)\b/i;

/**
 * Guard against LLMs stamping `event_date = today` (capture date) on general goals,
 * facts, or multi-date schedules that do not actually happen today.
 */
function sanitizeEventDate(
  raw: unknown,
  kind: MemoryKind,
  content: string,
  capturedAt: Date
): string | null {
  const normalized = normalizeEventDate(raw);
  if (!normalized) return null;

  const todayIso = toIsoDateUtc(capturedAt);
  if (normalized === todayIso) {
    const mentionsToday = EXPLICIT_TODAY_RE.test(content) || content.includes(todayIso);
    if (kind !== 'event' && !mentionsToday) {
      return null;
    }
    if (kind === 'event' && !mentionsToday) {
      return null;
    }
  }
  return normalized;
}

function clampUnit(raw: unknown, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (Number.isNaN(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

/**
 * Shared write path used by BOTH `save_memory` (real-time agent tool) AND Step 4 consolidation.
 * Runs Step 2 salience, Gemma 768d embedding, dedupe check, Step 3 entity resolution + 5 typed edges.
 */
export async function persistMemoryWithGraph(
  repo: MemoryRepository,
  embed: EmbedFn,
  userId: string,
  input: SaveMemoryInput,
  options: PersistMemoryOptions
): Promise<SaveMemoryResult> {
  const decayCfg = options.decayConfig ?? DEFAULT_DECAY_CONFIG;
  const capturedAt = input.capturedAt ?? new Date();
  const content = String(input.content ?? '').trim();
  if (!content) {
    throw new Error('save_memory requires non-empty content');
  }
  const kind = normalizeKind(input.kind);
  const durability = normalizeDurability(input.durability);
  const emotionalWeight = clampUnit(input.emotional_weight, 0.25);
  const emotionLabel = String(input.emotion_label ?? 'neutral').trim().toLowerCase() || 'neutral';
  const certainty = clampUnit(input.certainty, 1.0);
  const eventDate = sanitizeEventDate(input.event_date, kind, content, capturedAt);
  const rawEntities: RawEntityMention[] = (input.entities ?? [])
    .filter((e): e is RawEntityMention => Boolean(e && typeof e === 'object' && e.name))
    .map((e) => ({
      name: String(e.name).trim(),
      type: normalizeEntityType(e.type),
      role: typeof e.role === 'string' && e.role.trim() ? e.role.trim() : null,
    }))
    .filter((e) => !shouldSkipEntity(e, [userId]));

  const embedding = await embed(content);

  // Dedupe against memories already saved in the same conversation (prevents agent_tool + consolidation duplicates)
  if (options.dedupeWithinConversation && input.conversationId) {
    const existingConvMems = await repo.getMemoriesForConversation(userId, input.conversationId);
    const threshold = options.dedupeSimilarityThreshold ?? 0.86;
    const normNew = normalizeText(content);

    for (const existing of existingConvMems) {
      const exactMatch = normalizeText(existing.content) === normNew;
      const sim = cosineSimilarity(embedding, existing.embedding);
      if (exactMatch || sim >= threshold) {
        return {
          memory: existing,
          entitiesLinked: [],
          edgesCreated: 0,
          supersededMemoryIds: [],
          deduped: true,
        };
      }
    }
  }

  // Step 2: compute initial salience S0 and live strength at capture
  const { s0 } = computeInitialSalience(
    {
      durability,
      kind,
      emotional_weight: emotionalWeight,
      certainty,
      event_date: eventDate,
      referenceDate: toIsoDateUtc(capturedAt),
      entities: rawEntities,
    },
    decayCfg
  );
  const liveAtCapture = computeLiveStrength(
    {
      durability,
      kind,
      emotional_weight: emotionalWeight,
      certainty,
      event_date: eventDate,
      captured_at: capturedAt,
      entities: rawEntities,
    },
    capturedAt,
    decayCfg
  );

  const memory = await repo.insertMemory({
    userId,
    conversationId: input.conversationId ?? null,
    source: options.source,
    content,
    kind,
    durability,
    emotionalWeight,
    emotionLabel,
    certainty,
    eventDate,
    initialStrength: s0,
    cachedStrength: liveAtCapture.strength,
    decayBand: liveAtCapture.status,
    capturedAt,
    embedding,
  });

  // Step 3: resolve entities + wire `about` edges
  const entitiesLinked: EntityRow[] = [];
  for (const rawEnt of rawEntities) {
    const entEmb = await embed(`${rawEnt.name} ${rawEnt.role ?? ''}`.trim());
    const entity = await repo.resolveAndUpsertEntity(userId, rawEnt, entEmb);
    await repo.linkMemoryEntity(memory.id, entity.id, rawEnt.name, rawEnt.role ?? null);
    entitiesLinked.push(entity);
  }

  let edgesCreated = 0;
  const supersededMemoryIds: string[] = [];

  // Step 3 edge 2: `affiliated_with` (Person -> Org/Place/Project mentioned in role)
  const allUserEntities = await repo.getEntitiesForUser(userId);
  const orgEntities = allUserEntities.filter(
    (e) => e.entity_type === 'organization' || e.entity_type === 'project' || e.entity_type === 'place'
  );
  const personEntities = allUserEntities.filter((e) => e.entity_type === 'person');

  for (const person of personEntities) {
    if (!entitiesLinked.some((e) => e.id === person.id) && !entitiesLinked.some((e) => e.entity_type !== 'person')) {
      continue;
    }
    const roleBlob = normalizeText(person.roles.join(' '));
    for (const org of orgEntities) {
      if (org.normalized_name.length < 4) continue;
      if (roleBlob.includes(org.normalized_name)) {
        const added = await repo.upsertEdge({
          userId,
          fromType: 'entity',
          fromId: person.id,
          toType: 'entity',
          toId: org.id,
          edgeType: 'affiliated_with',
          metadata: { reason: `role mentions ${org.canonical_name}` },
        });
        if (added) edgesCreated++;
      }
    }
  }

  // Step 3 edges 3 & 4: `follows_up` and `supersedes` across memories sharing an entity
  for (const ent of entitiesLinked) {
    const siblingIds = (await repo.getMemoryIdsForEntity(ent.id)).filter((id) => id !== memory.id);
    if (siblingIds.length === 0) continue;
    const siblings = await repo.getMemoriesByIds(userId, siblingIds);

    // Most recent earlier memory on this entity -> `follows_up`
    const earlier = siblings
      .filter((s) => s.captured_at.getTime() <= memory.captured_at.getTime())
      .sort((a, b) => b.captured_at.getTime() - a.captured_at.getTime());

    if (earlier.length > 0) {
      const added = await repo.upsertEdge({
        userId,
        fromType: 'memory',
        fromId: memory.id,
        toType: 'memory',
        toId: earlier[0].id,
        edgeType: 'follows_up',
        metadata: { sharedEntity: ent.canonical_name },
      });
      if (added) edgesCreated++;
    }

    // Check `supersedes` against older siblings
    for (const older of earlier) {
      if (older.is_superseded) continue;
      if (shouldSupersede(memory, older, input.supersedes_hint)) {
        const added = await repo.upsertEdge({
          userId,
          fromType: 'memory',
          fromId: memory.id,
          toType: 'memory',
          toId: older.id,
          edgeType: 'supersedes',
          metadata: { sharedEntity: ent.canonical_name },
        });
        if (added) edgesCreated++;
        await repo.markSuperseded(userId, older.id, memory.id);
        supersededMemoryIds.push(older.id);
      }
    }
  }

  // Semantic / hint-driven `supersedes` fallback: catches entity-less preferences/habits
  // and cross-entity updates (e.g. "moved from Richmond to Lynchburg") when no entity overlaps.
  const hasSupersedeSignal = Boolean(input.supersedes_hint?.trim()) || SUPERSEDE_RE.test(memory.content);
  if (hasSupersedeSignal) {
    const candidateMap = new Map<string, MemoryRow>();

    const vecHits = await repo.findMemoriesByVector(userId, embedding, 16, 0.15);
    for (const hit of vecHits) candidateMap.set(hit.memory.id, hit.memory);

    if (input.supersedes_hint?.trim()) {
      const hintEmb = await embed(input.supersedes_hint.trim());
      const hintHits = await repo.findMemoriesByVector(userId, hintEmb, 16, 0.15);
      for (const hit of hintHits) candidateMap.set(hit.memory.id, hit.memory);
    }

    for (const older of candidateMap.values()) {
      if (older.id === memory.id || older.is_superseded) continue;
      if (supersededMemoryIds.includes(older.id)) continue;
      if (shouldSupersede(memory, older, input.supersedes_hint)) {
        const added = await repo.upsertEdge({
          userId,
          fromType: 'memory',
          fromId: memory.id,
          toType: 'memory',
          toId: older.id,
          edgeType: 'supersedes',
          metadata: { reason: input.supersedes_hint?.trim() ? 'supersedes_hint' : 'semantic_supersede' },
        });
        if (added) edgesCreated++;
        await repo.markSuperseded(userId, older.id, memory.id);
        supersededMemoryIds.push(older.id);
      }
    }
  }

  // Identity enrichment dedupe: supersede earlier thinner identity stubs even if no shared entity
  if (memory.kind === 'identity') {
    const existingActive = await repo.getAllNonSupersededMemories(userId, 100);
    for (const older of existingActive) {
      if (older.id === memory.id || older.kind !== 'identity') continue;
      if (supersededMemoryIds.includes(older.id)) continue;
      const sim = cosineSimilarity(embedding, older.embedding);
      if (isIdentityEnrichment(memory, older, sim)) {
        const added = await repo.upsertEdge({
          userId,
          fromType: 'memory',
          fromId: memory.id,
          toType: 'memory',
          toId: older.id,
          edgeType: 'supersedes',
          metadata: { reason: 'identity_enrichment', similarity: Number(sim.toFixed(3)) },
        });
        if (added) edgesCreated++;
        await repo.markSuperseded(userId, older.id, memory.id);
        supersededMemoryIds.push(older.id);
      }
    }
  }

  // Step 3 edge 5: `caused_by` (decision/goal triggered by elevated-emotion feeling/event in same conversation)
  if (input.conversationId) {
    const convMems = await repo.getMemoriesForConversation(userId, input.conversationId);
    const isAction = memory.kind === 'decision' || memory.kind === 'goal';
    const isTrigger =
      (memory.kind === 'feeling' || memory.kind === 'event' || memory.kind === 'relationship') &&
      memory.emotional_weight >= 0.6;

    if (isAction) {
      for (const other of convMems) {
        if (other.id === memory.id) continue;
        if (
          (other.kind === 'feeling' || other.kind === 'event' || other.kind === 'relationship') &&
          other.emotional_weight >= 0.6
        ) {
          const added = await repo.upsertEdge({
            userId,
            fromType: 'memory',
            fromId: memory.id,
            toType: 'memory',
            toId: other.id,
            edgeType: 'caused_by',
            metadata: { emotion: other.emotion_label, weight: other.emotional_weight },
          });
          if (added) edgesCreated++;
        }
      }
    } else if (isTrigger) {
      for (const other of convMems) {
        if (other.id === memory.id) continue;
        if (other.kind === 'decision' || other.kind === 'goal') {
          const added = await repo.upsertEdge({
            userId,
            fromType: 'memory',
            fromId: other.id,
            toType: 'memory',
            toId: memory.id,
            edgeType: 'caused_by',
            metadata: { emotion: memory.emotion_label, weight: memory.emotional_weight },
          });
          if (added) edgesCreated++;
        }
      }
    }
  }

  return {
    memory,
    entitiesLinked,
    edgesCreated,
    supersededMemoryIds,
    deduped: false,
  };
}

/**
 * Native Tool 1: `recall_memory` — hybrid entity + pgvector + 1-2 hop typed-edge story recall.
 * Searches ALL decay bands (active, fading, dormant) and feeds +1 recall reinforcement back into Step 2.
 */
export async function executeRecallMemory(
  repo: MemoryRepository,
  embed: EmbedFn,
  userId: string,
  input: RecallMemoryInput,
  decayCfg: DecayConfig = DEFAULT_DECAY_CONFIG
): Promise<RecallMemoryResult> {
  const now = input.now ?? new Date();
  const limit = input.limit ?? 16;
  const queryText = (input.entity ? `${input.entity} ${input.query}` : input.query).trim();
  const qNorm = normalizeText(input.entity || input.query);
  const qTokens = qNorm.split(/\s+/).filter((w) => w.length >= 2);

  const memoryHits = new Map<string, { score: number; reasons: Set<string> }>();
  const addHit = (memoryId: string, score: number, reason: string) => {
    const cur = memoryHits.get(memoryId) ?? { score: 0, reasons: new Set<string>() };
    cur.score += score;
    cur.reasons.add(reason);
    memoryHits.set(memoryId, cur);
  };

  // Seed 1: match canonical entities by name / roles
  const allEntities = await repo.getEntitiesForUser(userId);
  const entityById = new Map(allEntities.map((e) => [e.id, e]));
  const directEntityIds = new Set<string>();

  for (const ent of allEntities) {
    if (!qNorm) continue;
    const blob = normalizeText(`${ent.canonical_name} ${ent.roles.join(' ')}`);
    const exactOrSub =
      ent.normalized_name === qNorm ||
      ent.normalized_name.includes(qNorm) ||
      qNorm.includes(ent.normalized_name);
    const allTokens = qTokens.length > 0 && qTokens.every((t) => blob.includes(t));
    if (exactOrSub || allTokens) {
      directEntityIds.add(ent.id);
    }
  }

  // Expand 1 hop via `affiliated_with` (both directions: Person <-> Org)
  const expandedEntityIds = new Set(directEntityIds);
  const affiliationsByEntityId = new Map<string, string[]>();
  if (directEntityIds.size > 0) {
    const entEdges = await repo.getEdgesTouchingNodes(userId, 'entity', Array.from(directEntityIds));
    for (const e of entEdges) {
      if (e.edge_type !== 'affiliated_with') continue;
      if (directEntityIds.has(e.from_id)) {
        expandedEntityIds.add(e.to_id);
        const target = entityById.get(e.to_id);
        if (target) {
          const list = affiliationsByEntityId.get(e.from_id) ?? [];
          if (!list.includes(target.canonical_name)) list.push(target.canonical_name);
          affiliationsByEntityId.set(e.from_id, list);
        }
      }
      if (directEntityIds.has(e.to_id)) {
        expandedEntityIds.add(e.from_id);
      }
    }
  }

  // Pull all memories `about` direct + affiliated entities (across ALL decay bands including dormant!)
  if (expandedEntityIds.size > 0) {
    const links = await repo.getMemoryIdsForEntities(Array.from(expandedEntityIds));
    for (const link of links) {
      const ent = entityById.get(link.entity_id);
      if (!ent) continue;
      const isDirect = directEntityIds.has(link.entity_id);
      addHit(
        link.memory_id,
        isDirect ? 10 : 7,
        isDirect ? `entity: ${ent.canonical_name}` : `affiliated: ${ent.canonical_name}`
      );
    }
  }

  // Seed 2: lexical + pgvector semantic search across ALL memories (including dormant)
  const [lexicalMems, queryEmbedding] = await Promise.all([
    repo.findMemoriesByLexical(userId, input.query, limit),
    embed(queryText),
  ]);

  for (const m of lexicalMems) {
    addHit(m.id, 6, 'lexical match');
  }

  const minSimilarity = input.minSimilarity ?? 0.45;
  const vectorHits = await repo.findMemoriesByVector(userId, queryEmbedding, limit, minSimilarity);
  for (const { memory, similarity } of vectorHits) {
    addHit(memory.id, Number((similarity * 8).toFixed(2)), `semantic (${similarity.toFixed(2)})`);
  }

  // 1-hop typed edge walk on memory-to-memory edges (`follows_up`, `supersedes`, `caused_by`)
  const seedMemoryIds = Array.from(memoryHits.keys());
  const memEdges = await repo.getEdgesTouchingNodes(userId, 'memory', seedMemoryIds);
  const causalMemoryIds = new Set<string>();

  for (const e of memEdges) {
    if (e.from_type !== 'memory' || e.to_type !== 'memory') continue;
    if (e.edge_type === 'caused_by') causalMemoryIds.add(e.from_id);
    if (memoryHits.has(e.from_id)) {
      addHit(e.to_id, 4, `${e.edge_type} ← neighbor`);
    }
    if (memoryHits.has(e.to_id)) {
      addHit(e.from_id, 4, `${e.edge_type} → neighbor`);
    }
  }

  const allHitIds = Array.from(memoryHits.keys());
  const memories = await repo.getMemoriesByIds(userId, allHitIds);
  const memoryById = new Map(memories.map((m) => [m.id, m]));

  // Score, slice to limit, then order chronologically for the agent
  const topItems: RecallStoryItem[] = allHitIds
    .map((id): RecallStoryItem | null => {
      const memory = memoryById.get(id);
      const hit = memoryHits.get(id);
      if (!memory || !hit) return null;
      const live = computeLiveStrength(memory, now, decayCfg);
      return {
        memory,
        liveStrength: live.strength,
        decayBand: live.status,
        phase: live.phase,
        daysToEvent: live.daysToEvent,
        relevanceScore: hit.score,
        reasons: Array.from(hit.reasons),
        isSuperseded: memory.is_superseded,
        hasCausalTrigger: causalMemoryIds.has(memory.id),
      };
    })
    .filter((x): x is RecallStoryItem => x !== null)
    .sort((a, b) => b.relevanceScore - a.relevanceScore || b.liveStrength - a.liveStrength)
    .slice(0, limit);

  const story = [...topItems].sort((a, b) => {
    const da = a.memory.event_date ?? a.memory.captured_at.toISOString().slice(0, 10);
    const db = b.memory.event_date ?? b.memory.captured_at.toISOString().slice(0, 10);
    return da.localeCompare(db) || a.memory.captured_at.getTime() - b.memory.captured_at.getTime();
  });

  // Feed +1 spaced-repetition reinforcement back into Step 2 for recalled non-superseded memories
  const recalledActiveIds = story.filter((s) => !s.isSuperseded).map((s) => s.memory.id);
  await repo.recordRecalls(userId, recalledActiveIds, now, decayCfg);

  const matchedEntities = Array.from(expandedEntityIds)
    .map((id) => entityById.get(id))
    .filter((e): e is EntityRow => Boolean(e));

  const dormantRescued = story.filter((x) => x.decayBand === 'dormant').length;
  const fadingRescued = story.filter((x) => x.decayBand === 'fading').length;

  const briefing = formatStoryBriefing(
    input.entity || input.query,
    matchedEntities,
    affiliationsByEntityId,
    story
  );

  return {
    query: input.query,
    matchedEntities,
    story,
    dormantRescued,
    fadingRescued,
    briefing,
  };
}
