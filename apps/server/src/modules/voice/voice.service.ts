import type { TranscribeResponse } from '@ridgy/shared';
import type { AgentClient } from '../../agent/gemini-client.js';

const ALLOWED_AUDIO_MIME_PREFIXES = [
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/aac',
  'audio/flac',
  'audio/m4a',
  'audio/x-m4a',
];

function normalizeMimeType(rawMime: string): string {
  const base = rawMime.split(';')[0].trim().toLowerCase();
  if (base === 'audio/x-m4a') return 'audio/m4a';
  if (base === 'audio/x-wav') return 'audio/wav';
  if (base === 'audio/mp3') return 'audio/mpeg';
  return base || 'audio/webm';
}

export class VoiceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoiceValidationError';
  }
}

export class VoiceService {
  constructor(private readonly agentClient: AgentClient) {}

  async transcribe(buffer: Buffer, rawMimeType: string): Promise<TranscribeResponse> {
    if (!buffer || buffer.length === 0) {
      throw new VoiceValidationError('Audio payload is empty');
    }
    if (buffer.length > 20 * 1024 * 1024) {
      throw new VoiceValidationError('Audio file exceeds 20 MB limit');
    }

    const mimeType = normalizeMimeType(rawMimeType);
    const isAllowed = ALLOWED_AUDIO_MIME_PREFIXES.some((p) => mimeType.startsWith(p));
    if (!isAllowed) {
      throw new VoiceValidationError(`Unsupported audio mime type: ${mimeType}`);
    }

    const startedAt = Date.now();
    const audioBase64 = buffer.toString('base64');
    const result = await this.agentClient.transcribeAudio(audioBase64, mimeType);
    return {
      text: result.text,
      model: result.model,
      durationMs: Date.now() - startedAt,
    };
  }
}
