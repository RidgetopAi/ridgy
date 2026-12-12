import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import type { SettingsService } from './settings.service.js';

const updateSettingsSchema = z.object({
  gmailSendEnabled: z.boolean().optional(),
  mandrelEnabled: z.boolean().optional(),
  mandrelDefaultProject: z.string().max(100).nullable().optional(),
  defaultTimezone: z.string().min(1).max(100).optional(),
});

export function registerSettingsRoutes(
  app: FastifyInstance,
  authService: AuthService,
  settingsService: SettingsService
): void {
  const requireAuth = createRequireAuth(authService);

  app.get('/api/settings', { preHandler: [requireAuth] }, async (req, reply) => {
    const status = await settingsService.getSystemStatus(req.user!.id);
    return reply.send(status);
  });

  app.patch('/api/settings', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = updateSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid settings payload' });
    }
    await settingsService.updateSettings(req.user!.id, parsed.data);
    const status = await settingsService.getSystemStatus(req.user!.id);
    return reply.send(status);
  });
}
