-- Ridgy Core Runtime Schema (Slice 1)
-- Modular monolith: auth (users, auth_tokens) + chat (threads, mrps)
-- Coexists in the same Postgres+pgvector database as @ridgy/memory tables.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Auth Tokens (opaque bearer tokens, stored as SHA-256 hex)
CREATE TABLE IF NOT EXISTS auth_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_tokens_user
  ON auth_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires
  ON auth_tokens (expires_at);

-- 3. Threads
CREATE TABLE IF NOT EXISTS threads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memory_conversation_id UUID,
  title TEXT NOT NULL DEFAULT 'New Thread',
  domain TEXT NOT NULL DEFAULT 'general'
    CHECK (domain IN ('general', 'dev', 'work', 'personal', 'entertainment')),
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  summary TEXT,
  summary_through_seq INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_message_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_threads_user_updated
  ON threads (user_id, archived, COALESCE(last_message_at, created_at) DESC);

-- 4. First-class MRPs (Message-Response Pairs)
CREATE TABLE IF NOT EXISTS mrps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  user_text TEXT NOT NULL,
  assistant_text TEXT NOT NULL DEFAULT '',
  reports JSONB NOT NULL DEFAULT '[]'::jsonb,
  saved BOOLEAN NOT NULL DEFAULT FALSE,
  saved_note TEXT,
  model TEXT,
  model_tier TEXT NOT NULL DEFAULT 'hydrogen'
    CHECK (model_tier IN ('hydrogen', 'neon')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (thread_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_mrps_thread_seq
  ON mrps (thread_id, seq ASC);
CREATE INDEX IF NOT EXISTS idx_mrps_user_saved
  ON mrps (user_id, created_at DESC)
  WHERE saved = TRUE;
