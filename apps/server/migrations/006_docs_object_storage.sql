-- Dual storage for Docs: keep original uploaded file in S3/local object storage
-- alongside extracted text & pgvector chunks in Postgres.

ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS storage_backend TEXT CHECK (storage_backend IN ('local', 's3')),
  ADD COLUMN IF NOT EXISTS storage_key TEXT;
