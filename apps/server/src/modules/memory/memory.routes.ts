import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import type { MemoryService } from './memory.service.js';

const recallSchema = z.object({
  query: z.string().min(1),
  entity: z.string().optional(),
  timeframe: z.string().optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

export function registerMemoryRoutes(
  app: FastifyInstance,
  authService: AuthService,
  memoryService: MemoryService
): void {
  const requireAuth = createRequireAuth(authService);

  app.get('/api/memory/briefing', { preHandler: [requireAuth] }, async (req, reply) => {
    const briefing = await memoryService.getPassiveBriefing(req.user!.id);
    return reply.send(briefing);
  });

  app.post('/api/memory/recall', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = recallSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid recall query' });
    }
    try {
      const result = await memoryService.recallMemory(req.user!.id, parsed.data);
      return reply.send(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Memory recall failed';
      return reply.code(503).send({ error: message });
    }
  });
}
