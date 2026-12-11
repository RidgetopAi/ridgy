import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { THREAD_DOMAINS, type ThreadDomain } from '@ridgy/shared';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import type { PushService } from './push.service.js';
import { TodoNotFoundError, TodoValidationError, type TodosService } from './todos.service.js';

const domainSchema = z.enum(THREAD_DOMAINS as unknown as [ThreadDomain, ...ThreadDomain[]]);
const prioritySchema = z.enum(['low', 'normal', 'high']);
const statusSchema = z.enum(['open', 'done']);

const createTodoSchema = z.object({
  title: z.string().min(1).max(300),
  notes: z.string().max(4000).nullable().optional(),
  priority: prioritySchema.optional(),
  domain: domainSchema.optional(),
  dueAt: z.string().nullable().optional(),
  remindAt: z.string().nullable().optional(),
});

const updateTodoSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  notes: z.string().max(4000).nullable().optional(),
  status: statusSchema.optional(),
  priority: prioritySchema.optional(),
  domain: domainSchema.optional(),
  dueAt: z.string().nullable().optional(),
  remindAt: z.string().nullable().optional(),
});

const pushSubscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  userAgent: z.string().max(500).optional(),
});

const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url(),
});

export function registerTodosRoutes(
  app: FastifyInstance,
  authService: AuthService,
  todosService: TodosService,
  pushService: PushService
): void {
  const requireAuth = createRequireAuth(authService);

  app.get('/api/todos', { preHandler: [requireAuth] }, async (req, reply) => {
    const query = req.query as { status?: string; domain?: string };
    const status = query.status === 'open' || query.status === 'done' ? query.status : undefined;
    const domain =
      query.domain && (THREAD_DOMAINS as readonly string[]).includes(query.domain)
        ? (query.domain as ThreadDomain)
        : undefined;

    const todos = await todosService.listTodos(req.user!.id, { status, domain });
    return reply.send({ todos });
  });

  app.post('/api/todos', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = createTodoSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid todo payload' });
    }
    try {
      const todo = await todosService.createTodo(req.user!.id, parsed.data);
      return reply.code(201).send({ todo });
    } catch (err) {
      if (err instanceof TodoValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.patch('/api/todos/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateTodoSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid todo update payload' });
    }
    try {
      const todo = await todosService.updateTodo(req.user!.id, id, parsed.data);
      return reply.send({ todo });
    } catch (err) {
      if (err instanceof TodoNotFoundError) return reply.code(404).send({ error: err.message });
      if (err instanceof TodoValidationError) return reply.code(400).send({ error: err.message });
      throw err;
    }
  });

  app.delete('/api/todos/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await todosService.deleteTodo(req.user!.id, id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof TodoNotFoundError) return reply.code(404).send({ error: err.message });
      throw err;
    }
  });

  // Web Push endpoints
  app.get('/api/push/config', { preHandler: [requireAuth] }, async (req, reply) => {
    const config = await pushService.getConfig(req.user!.id);
    return reply.send(config);
  });

  app.post('/api/push/subscribe', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = pushSubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid push subscription' });
    }
    await pushService.subscribe(req.user!.id, parsed.data);
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/push/unsubscribe', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = pushUnsubscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid unsubscribe payload' });
    }
    await pushService.unsubscribe(req.user!.id, parsed.data.endpoint);
    return reply.code(204).send();
  });

  app.post('/api/push/test', { preHandler: [requireAuth] }, async (req, reply) => {
    const result = await pushService.sendToUser(req.user!.id, {
      title: 'Ridgy Notifications Active',
      body: 'Your reminders and alerts will arrive right here.',
      url: '/',
      tag: 'ridgy-test',
    });
    return reply.send(result);
  });
}
