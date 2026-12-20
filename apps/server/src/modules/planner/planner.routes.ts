import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PLANNER_SLOT_KEYS, type PlannerSlotKey } from '@ridgy/shared';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import {
  PlannerNotFoundError,
  PlannerValidationError,
  type PlannerService,
} from './planner.service.js';

const slotKeySchema = z.enum(PLANNER_SLOT_KEYS as unknown as [PlannerSlotKey, ...PlannerSlotKey[]]);
const ymdSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

const createAccountSchema = z.object({
  accountCode: z.string().trim().max(32).optional(),
  name: z.string().trim().min(1).max(200),
  dbaName: z.string().trim().max(200).nullable().optional(),
  address: z.string().trim().max(240).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(10).nullable().optional(),
  zip: z.string().trim().max(20).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  contactName: z.string().trim().max(120).nullable().optional(),
  creditLine: z.number().int().min(0).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const syncAccountsSchema = z.object({
  documentId: z.string().uuid().optional(),
});

const upsertBlockSchema = z.object({
  planDate: ymdSchema,
  slotKey: slotKeySchema,
  accountId: z.string().uuid().nullable().optional(),
  title: z.string().trim().max(200).optional(),
  customStartTime: z.string().trim().max(24).nullable().optional(),
  customEndTime: z.string().trim().max(24).nullable().optional(),
  purpose: z.string().max(4000).nullable().optional(),
  outcomeNotes: z.string().max(4000).nullable().optional(),
  contactedPrior: z.boolean().optional(),
  completed: z.boolean().optional(),
  syncToCalendar: z.boolean().optional(),
});

const updateBlockSchema = z.object({
  accountId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  customStartTime: z.string().trim().max(24).nullable().optional(),
  customEndTime: z.string().trim().max(24).nullable().optional(),
  purpose: z.string().max(4000).nullable().optional(),
  outcomeNotes: z.string().max(4000).nullable().optional(),
  contactedPrior: z.boolean().optional(),
  completed: z.boolean().optional(),
  syncToCalendar: z.boolean().optional(),
});

const moveBlockSchema = z.object({
  planDate: ymdSchema,
  slotKey: slotKeySchema,
});

export function registerPlannerRoutes(
  app: FastifyInstance,
  authService: AuthService,
  plannerService: PlannerService
): void {
  const requireAuth = createRequireAuth(authService);

  // ── Accounts ─────────────────────────────────────────────────────────────

  app.get('/api/planner/accounts', { preHandler: [requireAuth] }, async (req, reply) => {
    const query = req.query as {
      search?: string;
      city?: string;
      sort?: string;
      limit?: string;
    };
    const sort =
      query.sort === 'credit' || query.sort === 'least_visited' ? query.sort : 'name';
    const limit = query.limit ? Number.parseInt(query.limit, 10) : undefined;
    const accounts = await plannerService.listAccounts(req.user!.id, {
      search: query.search,
      city: query.city,
      sort,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    return reply.send({ accounts });
  });

  app.post('/api/planner/accounts', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = createAccountSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid account payload' });
    }
    try {
      const account = await plannerService.createAccount(req.user!.id, parsed.data);
      return reply.code(201).send({ account });
    } catch (err) {
      if (err instanceof PlannerValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/planner/accounts/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await plannerService.deleteAccount(req.user!.id, id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof PlannerNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/planner/accounts/sync', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = syncAccountsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid sync payload' });
    }
    try {
      const result = await plannerService.syncAccountsFromDocument(
        req.user!.id,
        parsed.data.documentId
      );
      return reply.send(result);
    } catch (err) {
      if (err instanceof PlannerNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      if (err instanceof PlannerValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  // ── Planner Blocks ───────────────────────────────────────────────────────

  app.get('/api/planner/blocks', { preHandler: [requireAuth] }, async (req, reply) => {
    const query = req.query as { start?: string; end?: string };
    if (!query.start || !query.end) {
      return reply.code(400).send({ error: 'start and end query parameters (YYYY-MM-DD) are required' });
    }
    try {
      const blocks = await plannerService.listBlocks(req.user!.id, {
        startDate: query.start,
        endDate: query.end,
      });
      return reply.send({ blocks });
    } catch (err) {
      if (err instanceof PlannerValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.put('/api/planner/blocks', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = upsertBlockSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid planner block payload' });
    }
    try {
      const block = await plannerService.upsertBlock(req.user!.id, parsed.data);
      return reply.send({ block });
    } catch (err) {
      if (err instanceof PlannerNotFoundError) return reply.code(404).send({ error: err.message });
      if (err instanceof PlannerValidationError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.patch('/api/planner/blocks/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateBlockSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid planner block update payload' });
    }
    try {
      const block = await plannerService.updateBlock(req.user!.id, id, parsed.data);
      return reply.send({ block });
    } catch (err) {
      if (err instanceof PlannerNotFoundError) return reply.code(404).send({ error: err.message });
      if (err instanceof PlannerValidationError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.post('/api/planner/blocks/:id/move', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = moveBlockSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid move payload' });
    }
    try {
      const block = await plannerService.moveBlock(
        req.user!.id,
        id,
        parsed.data.planDate,
        parsed.data.slotKey
      );
      return reply.send({ block });
    } catch (err) {
      if (err instanceof PlannerNotFoundError) return reply.code(404).send({ error: err.message });
      if (err instanceof PlannerValidationError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.post(
    '/api/planner/blocks/:id/sync-calendar',
    { preHandler: [requireAuth] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      try {
        const block = await plannerService.syncBlockToCalendar(req.user!.id, id);
        return reply.send({ block });
      } catch (err) {
        if (err instanceof PlannerNotFoundError) {
          return reply.code(404).send({ error: err.message });
        }
        const message = err instanceof Error ? err.message : 'Google Calendar sync failed';
        return reply.code(400).send({ error: message });
      }
    }
  );

  app.delete('/api/planner/blocks/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await plannerService.deleteBlock(req.user!.id, id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof PlannerNotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });
}
