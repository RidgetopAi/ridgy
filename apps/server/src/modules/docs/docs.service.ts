import crypto from 'node:crypto';
import path from 'node:path';
import type { Pool } from 'pg';
import { createGemmaEmbedder, type EmbedFn } from '@ridgy/memory';
import type {
  DocumentDetail,
  DocumentSearchHit,
  DocumentSummary,
  ThreadDomain,
} from '@ridgy/shared';
import type { ServerConfig } from '../../config/env.js';
import { createObjectStorage, type ObjectStorage } from '../attachments/storage.js';
import { chunkText, extractDocumentText, isSupportedDocument } from './extract.js';

const EXT_TO_DOC_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.sql': 'text/plain; charset=utf-8',
};

function resolveDocumentMimeType(filename: string, rawMimeType?: string): string {
  const normalized = (rawMimeType ?? '').split(';')[0].trim().toLowerCase();
  if (normalized && normalized !== 'application/octet-stream') {
    return rawMimeType!.trim();
  }
  const ext = path.extname(filename).toLowerCase();
  return EXT_TO_DOC_MIME[ext] ?? (normalized || 'application/octet-stream');
}

function safeExtension(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '';
}

interface DocumentRow {
  id: string;
  user_id: string;
  filename: string;
  title: string;
  mime_type: string;
  size_bytes: number;
  domain: ThreadDomain;
  content_text: string;
  char_count: number;
  chunk_count: number;
  storage_backend: 'local' | 's3' | null;
  storage_key: string | null;
  created_at: Date;
  updated_at: Date;
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? n.toFixed(6) : '0')).join(',')}]`;
}

export class DocNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocNotFoundError';
  }
}

export class DocValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocValidationError';
  }
}

export class DocsService {
  private readonly embed: EmbedFn;
  private readonly storage: ObjectStorage;
  private readonly signingKey: string;

  constructor(
    private readonly pool: Pool,
    config: ServerConfig,
    embedder?: EmbedFn,
    storage?: ObjectStorage
  ) {
    this.embed =
      embedder ??
      createGemmaEmbedder({
        url: config.embeddingUrl,
        model: config.embeddingModel,
        dim: 768,
      });
    this.storage = storage ?? createObjectStorage(config);
    this.signingKey = config.tokenEncryptionKey;
  }

  signDocumentUrl(docId: string, ttlSeconds = 86_400): string {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.computeSignature(docId, exp);
    return `/api/docs/${docId}/content?exp=${exp}&sig=${sig}`;
  }

  verifyDocumentSignature(
    docId: string,
    expRaw: string | undefined,
    sig: string | undefined
  ): boolean {
    if (!expRaw || !sig) return false;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
      return false;
    }
    const expected = this.computeSignature(docId, exp);
    const expectedBuf = Buffer.from(expected, 'hex');
    const actualBuf = Buffer.from(sig, 'hex');
    if (expectedBuf.length === 0 || expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  private computeSignature(docId: string, exp: number): string {
    return crypto
      .createHmac('sha256', this.signingKey)
      .update(`doc:${docId}:${exp}`)
      .digest('hex');
  }

  private toSummary(row: DocumentRow): DocumentSummary {
    const hasOriginalFile = Boolean(row.storage_key);
    return {
      id: row.id,
      userId: row.user_id,
      filename: row.filename,
      title: row.title,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      domain: row.domain,
      charCount: row.char_count,
      chunkCount: row.chunk_count,
      hasOriginalFile,
      fileUrl: hasOriginalFile ? this.signDocumentUrl(row.id) : null,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  private toDetail(row: DocumentRow): DocumentDetail {
    return {
      ...this.toSummary(row),
      contentText: row.content_text,
    };
  }

  async uploadDocument(
    userId: string,
    input: {
      filename: string;
      mimeType: string;
      buffer: Buffer;
      title?: string;
      domain?: ThreadDomain;
    }
  ): Promise<DocumentSummary> {
    if (!input.buffer || input.buffer.length === 0) {
      throw new DocValidationError('Uploaded file is empty');
    }
    if (input.buffer.length > 20 * 1024 * 1024) {
      throw new DocValidationError('File exceeds 20 MB limit');
    }
    if (!isSupportedDocument(input.filename, input.mimeType)) {
      throw new DocValidationError(
        `Unsupported file type (${input.filename}). Supported: PDF, Markdown, TXT, CSV, JSON, code files.`
      );
    }

    const contentText = await extractDocumentText(input.buffer, input.filename, input.mimeType);
    if (!contentText) {
      throw new DocValidationError(
        'No selectable text could be extracted from this file (if it is a scanned image PDF, OCR it first).'
      );
    }

    const chunks = chunkText(contentText);
    const title =
      input.title?.trim() || input.filename.replace(/\.[^.]+$/, '').trim() || input.filename;
    const domain: ThreadDomain = input.domain ?? 'work';

    // Best-effort embeddings (gracefully falls back to full-text search if Ollama is offline)
    const embeddings: Array<number[] | null> = [];
    for (const chunk of chunks) {
      try {
        const vec = await this.embed(chunk);
        embeddings.push(vec && vec.length === 768 ? vec : null);
      } catch (err) {
        console.warn(
          '[docs] Embedding unavailable during upload; indexed with full-text search only:',
          err
        );
        embeddings.push(null);
      }
    }

    const docId = crypto.randomUUID();
    const resolvedMimeType = resolveDocumentMimeType(input.filename, input.mimeType);
    const storageKey = `users/${userId}/docs/${docId}${safeExtension(input.filename)}`;

    await this.storage.putObject(storageKey, input.buffer, resolvedMimeType);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const docRes = await client.query<DocumentRow>(
        `INSERT INTO documents (
           id, user_id, filename, title, mime_type, size_bytes, domain, content_text,
           char_count, chunk_count, storage_backend, storage_key
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [
          docId,
          userId,
          input.filename,
          title,
          resolvedMimeType,
          input.buffer.length,
          domain,
          contentText,
          contentText.length,
          chunks.length,
          this.storage.backend,
          storageKey,
        ]
      );
      const doc = docRes.rows[0];

      for (let i = 0; i < chunks.length; i++) {
        const vec = embeddings[i];
        await client.query(
          `INSERT INTO document_chunks (document_id, user_id, chunk_index, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [doc.id, userId, i, chunks[i], vec ? toVectorLiteral(vec) : null]
        );
      }

      await client.query('COMMIT');
      return this.toSummary(doc);
    } catch (err) {
      await client.query('ROLLBACK');
      await this.storage.deleteObject(storageKey).catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listDocuments(userId: string): Promise<DocumentSummary[]> {
    const res = await this.pool.query<DocumentRow>(
      `SELECT id, user_id, filename, title, mime_type, size_bytes, domain, '' AS content_text,
              char_count, chunk_count, storage_backend, storage_key, created_at, updated_at
       FROM documents
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId]
    );
    return res.rows.map((row) => this.toSummary(row));
  }

  async countDocuments(userId: string): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM documents WHERE user_id = $1',
      [userId]
    );
    return Number(res.rows[0]?.count ?? 0);
  }

  async getDocument(userId: string, docId: string): Promise<DocumentDetail> {
    const res = await this.pool.query<DocumentRow>(
      'SELECT * FROM documents WHERE id = $1 AND user_id = $2',
      [docId, userId]
    );
    const row = res.rows[0];
    if (!row) throw new DocNotFoundError('Document not found');
    return this.toDetail(row);
  }

  async getDocumentContent(
    docId: string,
    requireUserId?: string
  ): Promise<{ body: Buffer; mimeType: string; filename: string }> {
    const res = await this.pool.query<DocumentRow>(
      'SELECT * FROM documents WHERE id = $1',
      [docId]
    );
    const row = res.rows[0];
    if (!row || (requireUserId && row.user_id !== requireUserId)) {
      throw new DocNotFoundError('Document not found');
    }
    if (!row.storage_key) {
      throw new DocNotFoundError('Original document file is not stored for this document');
    }
    const obj = await this.storage.getObject(row.storage_key);
    return {
      body: obj.body,
      mimeType: row.mime_type || obj.contentType || 'application/octet-stream',
      filename: row.filename,
    };
  }

  async deleteDocument(userId: string, docId: string): Promise<void> {
    const res = await this.pool.query<{ storage_key: string | null }>(
      `DELETE FROM documents
       WHERE id = $1 AND user_id = $2
       RETURNING storage_key`,
      [docId, userId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new DocNotFoundError('Document not found');
    }
    if (row.storage_key) {
      await this.storage.deleteObject(row.storage_key).catch(() => undefined);
    }
  }

  /**
   * Hybrid semantic (pgvector cosine) + keyword (Postgres FTS ts_rank) search across
   * uploaded documents. Works even when Ollama embeddings are unavailable.
   */
  async searchDocuments(
    userId: string,
    opts: { query: string; documentId?: string; limit?: number }
  ): Promise<DocumentSearchHit[]> {
    const query = opts.query.trim();
    if (!query) return [];
    const limit = Math.min(Math.max(opts.limit ?? 6, 1), 20);

    let queryVecLiteral: string | null = null;
    try {
      const vec = await this.embed(query);
      if (vec && vec.length === 768) {
        queryVecLiteral = toVectorLiteral(vec);
      }
    } catch {
      queryVecLiteral = null;
    }

    const params: unknown[] = [userId, query];
    let docFilter = '';
    if (opts.documentId) {
      params.push(opts.documentId);
      docFilter = `AND c.document_id = $${params.length}`;
    }

    if (queryVecLiteral) {
      params.push(queryVecLiteral);
      const vecIdx = params.length;
      params.push(limit);
      const limitIdx = params.length;

      const res = await this.pool.query<{
        chunk_id: string;
        document_id: string;
        document_title: string;
        filename: string;
        chunk_index: number;
        content: string;
        score: number;
      }>(
        `SELECT
           c.id AS chunk_id,
           c.document_id,
           d.title AS document_title,
           d.filename,
           c.chunk_index,
           c.content,
           (
             COALESCE(CASE WHEN c.embedding IS NOT NULL THEN 1.0 - (c.embedding <=> $${vecIdx}::vector) ELSE 0 END, 0) * 0.7
             + LEAST(ts_rank(c.tsv, websearch_to_tsquery('english', $2)) * 2.0, 1.0) * 0.3
           ) AS score
         FROM document_chunks c
         JOIN documents d ON d.id = c.document_id
         WHERE c.user_id = $1 ${docFilter}
         ORDER BY score DESC
         LIMIT $${limitIdx}`,
        params
      );

      return res.rows.map((r) => ({
        chunkId: r.chunk_id,
        documentId: r.document_id,
        documentTitle: r.document_title,
        filename: r.filename,
        chunkIndex: r.chunk_index,
        content: r.content,
        score: Number(Number(r.score).toFixed(4)),
      }));
    }

    // Fallback: Postgres FTS + ILIKE substring match
    params.push(`%${query}%`);
    const likeIdx = params.length;
    params.push(limit);
    const limitIdx = params.length;

    const res = await this.pool.query<{
      chunk_id: string;
      document_id: string;
      document_title: string;
      filename: string;
      chunk_index: number;
      content: string;
      score: number;
    }>(
      `SELECT
         c.id AS chunk_id,
         c.document_id,
         d.title AS document_title,
         d.filename,
         c.chunk_index,
         c.content,
         (
           ts_rank(c.tsv, websearch_to_tsquery('english', $2))
           + CASE WHEN c.content ILIKE $${likeIdx} THEN 0.25 ELSE 0 END
         ) AS score
       FROM document_chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE c.user_id = $1 ${docFilter}
         AND (c.tsv @@ websearch_to_tsquery('english', $2) OR c.content ILIKE $${likeIdx})
       ORDER BY score DESC
       LIMIT $${limitIdx}`,
      params
    );

    return res.rows.map((r) => ({
      chunkId: r.chunk_id,
      documentId: r.document_id,
      documentTitle: r.document_title,
      filename: r.filename,
      chunkIndex: r.chunk_index,
      content: r.content,
      score: Number(Number(r.score).toFixed(4)),
    }));
  }
}
