import type { FastifyInstance } from 'fastify';
import type { AuthService } from '../auth/auth.service.js';
import { createRequireAuth } from '../auth/auth.plugin.js';
import { VoiceValidationError, type VoiceService } from './voice.service.js';

export function registerVoiceRoutes(
  app: FastifyInstance,
  authService: AuthService,
  voiceService: VoiceService
): void {
  const requireAuth = createRequireAuth(authService);

  app.post('/api/voice/transcribe', { preHandler: [requireAuth] }, async (req, reply) => {
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'Audio file field is required (multipart/form-data)' });
    }
    const buffer = await file.toBuffer();
    try {
      const result = await voiceService.transcribe(buffer, file.mimetype || 'audio/webm');
      return reply.send(result);
    } catch (err) {
      if (err instanceof VoiceValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      const message = err instanceof Error ? err.message : 'Transcription failed';
      return reply.code(502).send({ error: message });
    }
  });
}
