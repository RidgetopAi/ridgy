import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AuthError, type AuthService } from './auth.service.js';
import { createRequireAuth } from './auth.plugin.js';

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  displayName: z.string().min(1).max(80).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export function registerAuthRoutes(app: FastifyInstance, authService: AuthService): void {
  const requireAuth = createRequireAuth(authService);

  app.post('/api/auth/register', async (req, reply) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid registration payload', details: parsed.error.flatten() });
    }
    try {
      const session = await authService.register(
        parsed.data.email,
        parsed.data.password,
        parsed.data.displayName ?? ''
      );
      return reply.code(201).send(session);
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid login payload' });
    }
    try {
      const session = await authService.login(parsed.data.email, parsed.data.password);
      return reply.send(session);
    } catch (err) {
      if (err instanceof AuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/auth/logout', { preHandler: [requireAuth] }, async (req, reply) => {
    if (req.rawToken) {
      await authService.revokeToken(req.rawToken);
    }
    return reply.code(204).send();
  });

  app.get('/api/auth/me', { preHandler: [requireAuth] }, async (req, reply) => {
    return reply.send({ user: req.user });
  });
}
