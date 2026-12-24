import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import { GoogleAuthError, type GoogleAuthService } from './google-auth.service.js';
import type { CalendarService } from './calendar.service.js';
import type { GmailService } from './gmail.service.js';

const authUrlSchema = z.object({
  label: z.string().max(40).nullable().optional(),
  loginHint: z.string().email().max(160).nullable().optional(),
});

const updateAccountSchema = z.object({
  label: z.string().max(40).nullable().optional(),
  isPrimary: z.boolean().optional(),
});

export function registerGoogleRoutes(
  app: FastifyInstance,
  authService: AuthService,
  googleAuth: GoogleAuthService,
  calendarService: CalendarService,
  gmailService: GmailService
): void {
  const requireAuth = createRequireAuth(authService);

  app.post('/api/google/auth-url', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = authUrlSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid auth-url payload' });
    }
    try {
      const url = await googleAuth.createAuthUrl(
        req.user!.id,
        parsed.data.label,
        parsed.data.loginHint
      );
      return reply.send({ url });
    } catch (err) {
      if (err instanceof GoogleAuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/google/callback', async (req, reply) => {
    const query = req.query as { code?: string; state?: string; error?: string };
    if (query.error) {
      return reply.redirect(`/?view=settings&google_error=${encodeURIComponent(query.error)}`);
    }
    if (!query.code || !query.state) {
      return reply.code(400).send({ error: 'Missing OAuth code or state' });
    }
    try {
      const account = await googleAuth.handleCallback(query.code, query.state);
      return reply.redirect(
        `/?view=settings&google_connected=${encodeURIComponent(account.email)}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google OAuth failed';
      return reply.redirect(`/?view=settings&google_error=${encodeURIComponent(msg)}`);
    }
  });

  app.get('/api/google/accounts', { preHandler: [requireAuth] }, async (req, reply) => {
    const accounts = await googleAuth.listAccounts(req.user!.id);
    return reply.send({ accounts });
  });

  app.patch('/api/google/accounts/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = updateAccountSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid account update payload' });
    }
    try {
      const account = await googleAuth.updateAccount(req.user!.id, id, parsed.data);
      return reply.send({ account });
    } catch (err) {
      if (err instanceof GoogleAuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/google/accounts/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      await googleAuth.disconnectAccount(req.user!.id, id);
      return reply.code(204).send();
    } catch (err) {
      if (err instanceof GoogleAuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/google/calendar/events', { preHandler: [requireAuth] }, async (req, reply) => {
    const query = req.query as { account?: string; days?: string };
    const days = Math.min(Math.max(Number(query.days || 7), 1), 60);
    const timeMin = new Date().toISOString();
    const timeMax = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    try {
      const result = await calendarService.listEvents(req.user!.id, {
        account: query.account,
        timeMin,
        timeMax,
      });
      return reply.send(result);
    } catch (err) {
      if (err instanceof GoogleAuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      const msg = err instanceof Error ? err.message : 'Calendar fetch failed';
      return reply.code(502).send({ error: msg });
    }
  });

  app.get('/api/google/gmail/messages', { preHandler: [requireAuth] }, async (req, reply) => {
    const query = req.query as { account?: string; q?: string; maxResults?: string };
    try {
      const result = await gmailService.searchMessages(req.user!.id, {
        account: query.account,
        query: query.q,
        maxResults: query.maxResults ? Number(query.maxResults) : 12,
      });
      return reply.send(result);
    } catch (err) {
      if (err instanceof GoogleAuthError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      const msg = err instanceof Error ? err.message : 'Gmail fetch failed';
      return reply.code(502).send({ error: msg });
    }
  });
}
