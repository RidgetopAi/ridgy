import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { THREAD_DOMAINS, type ChatStreamEvent, type ThreadDomain } from '@ridgy/shared';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import { ChatNotFoundError, type ChatService } from './chat.service.js';

const domainSchema = z.enum(THREAD_DOMAINS as unknown as [ThreadDomain, ...ThreadDomain[]]);

const createThreadSchema = z.object({
  title: z.string().trim().max(120).optional(),
  domain: domainSchema.optional(),
});

const updateThreadSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  domain: domainSchema.optional(),
  archived: z.boolean().optional(),
});

const sendMessageSchema = z
  .object({
    text: z.string().max(40_000).default(''),
    modelTier: z
      .enum(['helium', 'neon', 'hydrogen'])
      .optional()
      .transform((tier) => (tier === 'hydrogen' ? 'helium' : tier)),
    attachmentIds: z.array(z.string().uuid()).max(6).optional(),
  })
  .refine((d) => d.text.trim().length > 0 || (d.attachmentIds?.length ?? 0) > 0, {
    message: 'Message text or at least one image attachment is required',
  });

const updateMrpSchema = z.object({
  saved: z.boolean().optional(),
  savedNote: z.string().max(2000).nullable().optional(),
});

function formatSse(event: ChatStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function registerChatRoutes(
  app: FastifyInstance,
  authService: AuthService,
  chatService: ChatService
): void {
  const requireAuth = createRequireAuth(authService);

  app.get('/api/threads', { preHandler: [requireAuth] }, async (req, reply) => {
    const query = req.query as { archived?: string; domain?: string };
    const archived =
      query.archived === 'true' ? true : query.archived === 'false' ? false : undefined;
    const domain =
      query.domain && (THREAD_DOMAINS as readonly string[]).includes(query.domain)
        ? (query.domain as ThreadDomain)
        : undefined;

    const threads = await chatService.listThreads(req.user!.id, { archived, domain });
    return reply.send({ threads });
  });

  app.post('/api/threads', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = createThreadSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid thread payload' });
    }
    const thread = await chatService.createThread(req.user!.id, parsed.data);
    return reply.code(201).send({ thread });
  });

  app.patch('/api/threads/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateThreadSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid thread update payload' });
    }
    try {
      const thread = await chatService.updateThread(req.user!.id, id, parsed.data);
      return reply.send({ thread });
    } catch (err) {
      if (err instanceof ChatNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }
  });

  app.delete('/api/threads/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await chatService.deleteThread(req.user!.id, id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof ChatNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }
  });

  app.get('/api/threads/:id/mrps', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const mrps = await chatService.listMrps(req.user!.id, id);
      return reply.send({ mrps });
    } catch (err) {
      if (err instanceof ChatNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }
  });

  app.post('/api/threads/:id/messages', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Message text is required' });
    }

    // Verify thread exists before switching to SSE stream
    try {
      await chatService.getThreadRow(req.user!.id, id);
    } catch (err) {
      if (err instanceof ChatNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }

    reply.hijack();
    const raw = reply.raw;
    const origin = req.headers.origin;
    if (origin) {
      raw.setHeader('Access-Control-Allow-Origin', origin);
      raw.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    raw.setHeader('Cache-Control', 'no-cache, no-transform');
    raw.setHeader('Connection', 'keep-alive');
    raw.setHeader('X-Accel-Buffering', 'no');
    raw.flushHeaders?.();

    const emit = (event: ChatStreamEvent) => {
      if (!raw.writableEnded) {
        raw.write(formatSse(event));
      }
    };

    try {
      await chatService.streamTurn(
        req.user!.id,
        id,
        parsed.data.text,
        parsed.data.modelTier ?? 'helium',
        emit,
        parsed.data.attachmentIds ?? []
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Streaming turn failed';
      emit({ type: 'error', message });
    } finally {
      if (!raw.writableEnded) {
        raw.end();
      }
    }
  });

  app.post('/api/threads/:id/consolidate', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const result = await chatService.consolidateThread(req.user!.id, id);
      return reply.send(result);
    } catch (err) {
      if (err instanceof ChatNotFoundError) return reply.code(404).send({ error: err.message });
      const message = err instanceof Error ? err.message : 'Consolidation failed';
      return reply.code(503).send({ error: message });
    }
  });

  app.get('/api/mrps/saved', { preHandler: [requireAuth] }, async (req, reply) => {
    const mrps = await chatService.listSavedMrps(req.user!.id);
    return reply.send({ mrps });
  });

  app.patch('/api/mrps/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateMrpSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid MRP update payload' });
    }
    try {
      const mrp = await chatService.updateMrp(req.user!.id, id, parsed.data);
      return reply.send({ mrp });
    } catch (err) {
      if (err instanceof ChatNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }
  });
}
