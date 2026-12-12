import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { THREAD_DOMAINS, type ThreadDomain } from '@ridgy/shared';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import { DocNotFoundError, DocValidationError, type DocsService } from './docs.service.js';

const searchSchema = z.object({
  query: z.string().min(1).max(500),
  documentId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

export function registerDocsRoutes(
  app: FastifyInstance,
  authService: AuthService,
  docsService: DocsService
): void {
  const requireAuth = createRequireAuth(authService);

  app.get('/api/docs', { preHandler: [requireAuth] }, async (req, reply) => {
    const documents = await docsService.listDocuments(req.user!.id);
    return reply.send({ documents });
  });

  app.post('/api/docs/upload', { preHandler: [requireAuth] }, async (req, reply) => {
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'File field is required (multipart/form-data)' });
    }
    const buffer = await file.toBuffer();
    const fields = file.fields as Record<string, { value?: string } | undefined>;
    const rawDomain = fields?.domain?.value;
    const domain: ThreadDomain =
      rawDomain && (THREAD_DOMAINS as readonly string[]).includes(rawDomain)
        ? (rawDomain as ThreadDomain)
        : 'work';
    const title = fields?.title?.value;

    try {
      const document = await docsService.uploadDocument(req.user!.id, {
        filename: file.filename || 'untitled.txt',
        mimeType: file.mimetype || 'application/octet-stream',
        buffer,
        title,
        domain,
      });
      return reply.code(201).send({ document });
    } catch (err) {
      if (err instanceof DocValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/docs/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const document = await docsService.getDocument(req.user!.id, id);
      return reply.send({ document });
    } catch (err) {
      if (err instanceof DocNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }
  });

  app.delete('/api/docs/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await docsService.deleteDocument(req.user!.id, id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof DocNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }
  });

  app.post('/api/docs/search', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = searchSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid search query' });
    }
    const hits = await docsService.searchDocuments(req.user!.id, parsed.data);
    return reply.send({ hits });
  });
}
