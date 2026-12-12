import crypto from 'node:crypto';
import path from 'node:path';
import type { Pool } from 'pg';
import type { MrpAttachment } from '@ridgy/shared';
import type { ObjectStorage } from './storage.js';

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_TURN = 6;

const ALLOWED_IMAGE_MIMES = new Map<string, string>([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/heic', '.heic'],
  ['image/heif', '.heif'],
]);

const EXT_TO_MIME = new Map<string, string>([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.heic', 'image/heic'],
  ['.heif', 'image/heif'],
]);

export interface InlineImageInput {
  id: string;
  filename: string;
  mimeType: string;
  dataBase64: string;
}

interface AttachmentRow {
  id: string;
  user_id: string;
  mrp_id: string | null;
  filename: string;
  mime_type: string;
  size_bytes: number;
  storage_backend: 'local' | 's3';
  storage_key: string;
  created_at: Date;
}

export class AttachmentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentValidationError';
  }
}

export class AttachmentNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentNotFoundError';
  }
}

export function resolveImageMimeType(filename: string, rawMimeType?: string): {
  mimeType: string;
  ext: string;
} {
  const normalizedMime = (rawMimeType ?? '').split(';')[0].trim().toLowerCase();
  if (normalizedMime === 'image/jpg') {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }
  const extFromMime = ALLOWED_IMAGE_MIMES.get(normalizedMime);
  if (extFromMime) {
    return { mimeType: normalizedMime, ext: extFromMime };
  }

  const ext = path.extname(filename).toLowerCase();
  const mimeFromExt = EXT_TO_MIME.get(ext);
  if (mimeFromExt) {
    return { mimeType: mimeFromExt, ext: ext === '.jpeg' ? '.jpg' : ext };
  }

  throw new AttachmentValidationError(
    `Unsupported image type (${rawMimeType || ext || 'unknown'}). Allowed: JPEG, PNG, WebP, GIF, HEIC/HEIF.`
  );
}

export class AttachmentsService {
  constructor(
    private readonly pool: Pool,
    private readonly storage: ObjectStorage,
    private readonly signingKey: string
  ) {}

  get storageInfo(): { backend: 'local' | 's3'; bucket: string | null; endpoint: string | null } {
    return {
      backend: this.storage.backend,
      bucket: this.storage.bucket,
      endpoint: this.storage.endpoint,
    };
  }

  signAttachmentUrl(attachmentId: string, ttlSeconds = 86_400): string {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.computeSignature(attachmentId, exp);
    return `/api/attachments/${attachmentId}/content?exp=${exp}&sig=${sig}`;
  }

  verifyAttachmentSignature(attachmentId: string, expRaw: string | undefined, sig: string | undefined): boolean {
    if (!expRaw || !sig) return false;
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
      return false;
    }
    const expected = this.computeSignature(attachmentId, exp);
    const expectedBuf = Buffer.from(expected, 'hex');
    const actualBuf = Buffer.from(sig, 'hex');
    if (expectedBuf.length === 0 || expectedBuf.length !== actualBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  private computeSignature(attachmentId: string, exp: number): string {
    return crypto
      .createHmac('sha256', this.signingKey)
      .update(`${attachmentId}:${exp}`)
      .digest('hex');
  }

  refreshAttachmentUrls(attachments: MrpAttachment[]): MrpAttachment[] {
    if (!Array.isArray(attachments) || attachments.length === 0) return [];
    return attachments.map((att) => ({
      ...att,
      url: this.signAttachmentUrl(att.id),
    }));
  }

  private toDto(row: AttachmentRow): MrpAttachment {
    return {
      id: row.id,
      filename: row.filename,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      url: this.signAttachmentUrl(row.id),
      createdAt: row.created_at.toISOString(),
    };
  }

  async uploadImage(
    userId: string,
    input: { filename: string; mimeType?: string; buffer: Buffer }
  ): Promise<MrpAttachment> {
    if (!input.buffer || input.buffer.length === 0) {
      throw new AttachmentValidationError('Uploaded image is empty');
    }
    if (input.buffer.length > MAX_IMAGE_BYTES) {
      throw new AttachmentValidationError(
        `Image exceeds maximum size of ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB`
      );
    }

    const safeFilename = path.basename(input.filename || 'photo.jpg').slice(0, 180) || 'photo.jpg';
    const { mimeType, ext } = resolveImageMimeType(safeFilename, input.mimeType);

    const id = crypto.randomUUID();
    const storageKey = `users/${userId}/attachments/${id}${ext}`;

    await this.storage.putObject(storageKey, input.buffer, mimeType);

    try {
      const res = await this.pool.query<AttachmentRow>(
        `INSERT INTO attachments (id, user_id, filename, mime_type, size_bytes, storage_backend, storage_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [id, userId, safeFilename, mimeType, input.buffer.length, this.storage.backend, storageKey]
      );
      return this.toDto(res.rows[0]);
    } catch (err) {
      await this.storage.deleteObject(storageKey).catch(() => undefined);
      throw err;
    }
  }

  async getContentById(attachmentId: string, requireUserId?: string): Promise<{
    body: Buffer;
    mimeType: string;
    filename: string;
  }> {
    const res = await this.pool.query<AttachmentRow>(
      'SELECT * FROM attachments WHERE id = $1',
      [attachmentId]
    );
    const row = res.rows[0];
    if (!row || (requireUserId && row.user_id !== requireUserId)) {
      throw new AttachmentNotFoundError('Attachment not found');
    }
    const obj = await this.storage.getObject(row.storage_key);
    return {
      body: obj.body,
      mimeType: row.mime_type || obj.contentType || 'application/octet-stream',
      filename: row.filename,
    };
  }

  async resolveForTurn(
    userId: string,
    attachmentIds: string[]
  ): Promise<{ attachments: MrpAttachment[]; inlineImages: InlineImageInput[] }> {
    const uniqueIds = Array.from(new Set(attachmentIds)).slice(0, MAX_ATTACHMENTS_PER_TURN);
    if (uniqueIds.length === 0) {
      return { attachments: [], inlineImages: [] };
    }

    const res = await this.pool.query<AttachmentRow>(
      `SELECT * FROM attachments
       WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, uniqueIds]
    );

    const byId = new Map(res.rows.map((r) => [r.id, r]));
    const attachments: MrpAttachment[] = [];
    const inlineImages: InlineImageInput[] = [];

    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row) continue;
      attachments.push(this.toDto(row));
      const obj = await this.storage.getObject(row.storage_key);
      inlineImages.push({
        id: row.id,
        filename: row.filename,
        mimeType: row.mime_type,
        dataBase64: obj.body.toString('base64'),
      });
    }

    return { attachments, inlineImages };
  }

  async linkToMrp(userId: string, mrpId: string, attachmentIds: string[]): Promise<void> {
    if (attachmentIds.length === 0) return;
    await this.pool.query(
      `UPDATE attachments
       SET mrp_id = $1
       WHERE user_id = $2 AND id = ANY($3::uuid[])`,
      [mrpId, userId, attachmentIds]
    );
  }

  async deleteAttachment(userId: string, attachmentId: string): Promise<void> {
    const res = await this.pool.query<AttachmentRow>(
      `DELETE FROM attachments
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [attachmentId, userId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new AttachmentNotFoundError('Attachment not found');
    }
    await this.storage.deleteObject(row.storage_key).catch(() => undefined);
  }
}
