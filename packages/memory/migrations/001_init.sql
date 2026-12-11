-- Ridgy Core Memory Schema (Step 4 — Locked Decision 221caad7)
-- Postgres 18 + pgvector (Gemma 768d embeddings, multi-user from Day 1)

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Conversations
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'consolidated', 'archived')),
  summary TEXT,
  consolidated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_conversations_user_activity
  ON conversations (user_id, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_status_activity
  ON conversations (status, last_activity_at);

-- 2. Messages (keeps BOTH user and assistant turns for Step 1 extraction)
CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  extraction_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (extraction_status IN ('pending', 'extracted', 'skipped'))
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
  ON messages (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_pending
  ON messages (conversation_id, extraction_status)
  WHERE extraction_status = 'pending';

-- 3. Memories (Step 1 structured fields + Step 2 salience/decay + lifecycle + Gemma 768d vector)
CREATE TABLE IF NOT EXISTS memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'consolidation'
    CHECK (source IN ('consolidation', 'agent_tool', 'import')),

  -- Step 1 locked fields
  content TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'fact'
    CHECK (kind IN ('fact', 'event', 'decision', 'preference', 'goal', 'relationship', 'feeling', 'identity')),
  durability TEXT NOT NULL DEFAULT 'long_term'
    CHECK (durability IN ('permanent', 'long_term', 'short_term', 'ephemeral')),
  emotional_weight REAL NOT NULL DEFAULT 0.2
    CHECK (emotional_weight >= 0.0 AND emotional_weight <= 1.0),
  emotion_label TEXT NOT NULL DEFAULT 'neutral',
  certainty REAL NOT NULL DEFAULT 1.0
    CHECK (certainty >= 0.0 AND certainty <= 1.0),
  event_date DATE,

  -- Step 2 wall-clock salience & reinforcement
  initial_strength REAL NOT NULL,
  cached_strength REAL NOT NULL,
  decay_band TEXT NOT NULL DEFAULT 'active'
    CHECK (decay_band IN ('active', 'fading', 'dormant')),
  recall_count INTEGER NOT NULL DEFAULT 0,
  recall_timestamps TIMESTAMPTZ[] NOT NULL DEFAULT '{}',
  last_recalled_at TIMESTAMPTZ,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Lifecycle (never hard-deleted; superseded memories stay for story history)
  is_superseded BOOLEAN NOT NULL DEFAULT FALSE,
  superseded_by UUID REFERENCES memories(id) ON DELETE SET NULL,

  -- Gemma 768d embedding
  embedding vector(768)
);

CREATE INDEX IF NOT EXISTS idx_memories_user_active_strength
  ON memories (user_id, is_superseded, cached_strength DESC);
CREATE INDEX IF NOT EXISTS idx_memories_user_event_date
  ON memories (user_id, event_date ASC)
  WHERE event_date IS NOT NULL AND is_superseded = FALSE;
CREATE INDEX IF NOT EXISTS idx_memories_user_durability
  ON memories (user_id, durability, cached_strength DESC)
  WHERE is_superseded = FALSE;
CREATE INDEX IF NOT EXISTS idx_memories_conversation
  ON memories (conversation_id)
  WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_memories_embedding_hnsw
  ON memories USING hnsw (embedding vector_cosine_ops);

-- 4. Entities (Step 3 canonical disambiguated entities)
CREATE TABLE IF NOT EXISTS entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  canonical_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('person', 'organization', 'place', 'project', 'thing', 'concept')),
  role TEXT,
  roles TEXT[] NOT NULL DEFAULT '{}',
  aliases TEXT[] NOT NULL DEFAULT '{}',
  mention_count INTEGER NOT NULL DEFAULT 1,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  embedding vector(768)
);

CREATE INDEX IF NOT EXISTS idx_entities_user_norm_type
  ON entities (user_id, normalized_name, entity_type);
CREATE INDEX IF NOT EXISTS idx_entities_user_mentions
  ON entities (user_id, mention_count DESC);
CREATE INDEX IF NOT EXISTS idx_entities_embedding_hnsw
  ON entities USING hnsw (embedding vector_cosine_ops);

-- 5. Memory <-> Entity (`about` edge)
CREATE TABLE IF NOT EXISTS memory_entities (
  memory_id UUID NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  entity_id UUID NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  mention_text TEXT NOT NULL,
  role_in_memory TEXT,
  PRIMARY KEY (memory_id, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_memory_entities_entity
  ON memory_entities (entity_id, memory_id);

-- 6. Typed Edges (`affiliated_with`, `follows_up`, `supersedes`, `caused_by`)
CREATE TABLE IF NOT EXISTS edges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  from_type TEXT NOT NULL CHECK (from_type IN ('memory', 'entity')),
  from_id UUID NOT NULL,
  to_type TEXT NOT NULL CHECK (to_type IN ('memory', 'entity')),
  to_id UUID NOT NULL,
  edge_type TEXT NOT NULL
    CHECK (edge_type IN ('affiliated_with', 'follows_up', 'supersedes', 'caused_by')),
  weight REAL NOT NULL DEFAULT 1.0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, from_type, from_id, to_type, to_id, edge_type)
);

CREATE INDEX IF NOT EXISTS idx_edges_user_from
  ON edges (user_id, from_type, from_id, edge_type);
CREATE INDEX IF NOT EXISTS idx_edges_user_to
  ON edges (user_id, to_type, to_id, edge_type);

-- 7. Consolidation Runs (audit & idempotency log)
CREATE TABLE IF NOT EXISTS consolidation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('inactivity_15m', 'conversation_end', 'manual')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  messages_processed INTEGER NOT NULL DEFAULT 0,
  memories_created INTEGER NOT NULL DEFAULT 0,
  memories_deduped INTEGER NOT NULL DEFAULT 0,
  edges_created INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_consolidation_runs_conv
  ON consolidation_runs (conversation_id, started_at DESC);
