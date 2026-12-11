import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserProfile } from '@ridgy/shared';
import type { AuthService } from './auth.service.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: UserProfile;
    rawToken?: string;
  }
}

export function extractBearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

export function createRequireAuth(authService: AuthService) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const token = extractBearerToken(req);
    if (!token) {
      await reply.code(401).send({ error: 'Authentication required' });
      return;
    }
    const user = await authService.verifyToken(token);
    if (!user) {
      await reply.code(401).send({ error: 'Invalid or expired token' });
      return;
    }
    req.user = user;
    req.rawToken = token;
  };
}
