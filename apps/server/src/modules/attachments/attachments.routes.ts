import type { FastifyInstance } from 'fastify';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth, extractBearerToken } from '../auth/auth.plugin.js';
import {
  AttachmentNotFoundError,
  AttachmentValidationError,
  type AttachmentsService,
} from './attachments.service.js';

export function registerAttachmentsRoutes(
  app: FastifyInstance,
  authService: AuthService,
  attachmentsService: AttachmentsService
): void {
  const requireAuth = createRequireAuth(authService);

  app.post('/api/attachments/upload', { preHandler: [requireAuth] }, async (req, reply) => {
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'Image file is required' });
    }
    const buffer = await file.toBuffer();
    try {
      const attachment = await attachmentsService.uploadImage(req.user!.id, {
        filename: file.filename || 'photo.jpg',
        mimeType: file.mimetype,
        buffer,
      });
      return reply.code(201).send({ attachment });
    } catch (err) {
      if (err instanceof AttachmentValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/attachments/:id/content', async (req, reply) => {
    const { id } = req.params as { id: string };
    const query = req.query as { exp?: string; sig?: string };

    let authorizedUserId: string | undefined;
    const hasValidSig = attachmentsService.verifyAttachmentSignature(id, query.exp, query.sig);

    if (!hasValidSig) {
      const token = extractBearerToken(req);
      if (!token) {
        return reply.code(401).send({ error: 'Authentication or valid signature required' });
      }
      const user = await authService.verifyToken(token);
      if (!user) {
        return reply.code(401).send({ error: 'Invalid or expired token' });
      }
      authorizedUserId = user.id;
    }

    try {
      const content = await attachmentsService.getContentById(id, authorizedUserId);
      const safeName = content.filename.replace(/["\r\n]/g, '_');
      return reply
        .header('Content-Type', content.mimeType)
        .header('Content-Disposition', `inline; filename="${safeName}"`)
        .header('Cache-Control', 'private, max-age=3600')
        .send(content.body);
    } catch (err) {
      if (err instanceof AttachmentNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/attachments/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await attachmentsService.deleteAttachment(req.user!.id, id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof AttachmentNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });
}
