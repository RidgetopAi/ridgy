import type { FastifyInstance } from 'fastify';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import { MandrelBridgeError, type MandrelBridgeService } from './mandrel.service.js';

export function registerMandrelRoutes(
  app: FastifyInstance,
  authService: AuthService,
  mandrelService: MandrelBridgeService
): void {
  const requireAuth = createRequireAuth(authService);

  app.get('/api/mandrel/ping', { preHandler: [requireAuth] }, async (_req, reply) => {
    try {
      const output = await mandrelService.ping();
      return reply.send({ ok: true, output });
    } catch (err) {
      if (err instanceof MandrelBridgeError) {
        return reply.code(err.statusCode).send({ ok: false, error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/mandrel/projects', { preHandler: [requireAuth] }, async (_req, reply) => {
    try {
      const output = await mandrelService.listProjects();
      return reply.send({ ok: true, output });
    } catch (err) {
      if (err instanceof MandrelBridgeError) {
        return reply.code(err.statusCode).send({ ok: false, error: err.message });
      }
      throw err;
    }
  });
}
