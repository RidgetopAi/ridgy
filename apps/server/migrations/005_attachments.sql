-- Slice 5: Field Image Uploads & S3-Compatible Object Storage

CREATE TABLE IF NOT EXISTS attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mrp_id UUID REFERENCES mrps(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_backend TEXT NOT NULL CHECK (storage_backend IN ('local', 's3')),
  storage_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attachments_user_created
  ON attachments (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_attachments_mrp
  ON attachments (mrp_id)
  WHERE mrp_id IS NOT NULL;

ALTER TABLE mrps
  ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;
