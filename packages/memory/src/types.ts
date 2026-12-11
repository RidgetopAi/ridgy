export type MemoryKind =
  | 'fact'
  | 'event'
  | 'decision'
  | 'preference'
  | 'goal'
  | 'relationship'
  | 'feeling'
  | 'identity';

export type MemoryDurability = 'permanent' | 'long_term' | 'short_term' | 'ephemeral';

export type DecayBand = 'active' | 'fading' | 'dormant';

export type MemorySource = 'consolidation' | 'agent_tool' | 'import';

export type EntityType = 'person' | 'organization' | 'place' | 'project' | 'thing' | 'concept';

export type EdgeType = 'affiliated_with' | 'follows_up' | 'supersedes' | 'caused_by';

export type NodeType = 'memory' | 'entity';

export type ConversationStatus = 'active' | 'consolidated' | 'archived';

export type MessageRole = 'user' | 'assistant';

export type ExtractionStatus = 'pending' | 'extracted' | 'skipped';

export type ConsolidationTrigger = 'inactivity_15m' | 'conversation_end' | 'manual';

export interface RawEntityMention {
  name: string;
  type: EntityType;
  role?: string | null;
}

export interface ExtractedMemory {
  content: string;
  kind: MemoryKind;
  durability: MemoryDurability;
  emotional_weight: number;
  emotion_label: string;
  certainty: number;
  event_date: string | null;
  entities: RawEntityMention[];
}

export interface ExtractionResult {
  conversation_summary: string | null;
  memories: ExtractedMemory[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    costUsd: number;
    latencyMs: number;
  };
}

export interface ConversationRow {
  id: string;
  user_id: string;
  started_at: Date;
  last_activity_at: Date;
  status: ConversationStatus;
  summary: string | null;
  consolidated_at: Date | null;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: MessageRole;
  content: string;
  created_at: Date;
  extraction_status: ExtractionStatus;
}

export interface MemoryRow {
  id: string;
  user_id: string;
  conversation_id: string | null;
  source: MemorySource;
  content: string;
  kind: MemoryKind;
  durability: MemoryDurability;
  emotional_weight: number;
  emotion_label: string;
  certainty: number;
  event_date: string | null; // YYYY-MM-DD
  initial_strength: number;
  cached_strength: number;
  decay_band: DecayBand;
  recall_count: number;
  recall_timestamps: Date[];
  last_recalled_at: Date | null;
  captured_at: Date;
  is_superseded: boolean;
  superseded_by: string | null;
  embedding: number[] | null;
}

export interface EntityRow {
  id: string;
  user_id: string;
  canonical_name: string;
  normalized_name: string;
  entity_type: EntityType;
  role: string | null;
  roles: string[];
  aliases: string[];
  mention_count: number;
  first_seen_at: Date;
  last_seen_at: Date;
  embedding: number[] | null;
}

export interface EdgeRow {
  id: string;
  user_id: string;
  from_type: NodeType;
  from_id: string;
  to_type: NodeType;
  to_id: string;
  edge_type: EdgeType;
  weight: number;
  metadata: Record<string, unknown>;
  created_at: Date;
}

export interface RecallMemoryInput {
  query: string;
  entity?: string;
  timeframe?: string;
  limit?: number;
  minSimilarity?: number;
  now?: Date;
}

export interface RecallStoryItem {
  memory: MemoryRow;
  liveStrength: number;
  decayBand: DecayBand;
  phase: string;
  daysToEvent: number | null;
  relevanceScore: number;
  reasons: string[];
  isSuperseded: boolean;
  hasCausalTrigger: boolean;
}

export interface RecallMemoryResult {
  query: string;
  matchedEntities: EntityRow[];
  story: RecallStoryItem[];
  dormantRescued: number;
  fadingRescued: number;
  briefing: string;
}

export interface SaveMemoryInput {
  content: string;
  kind?: MemoryKind;
  durability?: MemoryDurability;
  emotional_weight?: number;
  emotion_label?: string;
  certainty?: number;
  event_date?: string | null;
  entities?: RawEntityMention[];
  supersedes_hint?: string;
  conversationId?: string | null;
  capturedAt?: Date;
}

export interface SaveMemoryResult {
  memory: MemoryRow;
  entitiesLinked: EntityRow[];
  edgesCreated: number;
  supersededMemoryIds: string[];
  deduped: boolean;
}

export interface PassiveBriefingResult {
  text: string;
  wordCount: number;
  slots: {
    core: MemoryRow[];
    upcoming: MemoryRow[];
    recentSummaries: Array<{ conversationId: string; summary: string; lastActivityAt: Date }>;
    topActive: MemoryRow[];
  };
  latencyMs: number;
}

export interface ConsolidationResult {
  conversationId: string;
  trigger: ConsolidationTrigger;
  messagesProcessed: number;
  memoriesCreated: number;
  memoriesDeduped: number;
  edgesCreated: number;
  summary: string | null;
  costUsd: number;
}
