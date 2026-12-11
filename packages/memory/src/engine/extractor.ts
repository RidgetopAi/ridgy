/**
 * Ridgy Step 1 — SubQ Savant-1.4-low Episodic Extractor Client (Decision 43d07db5).
 */

import type {
  EntityType,
  ExtractedMemory,
  ExtractionResult,
  MemoryDurability,
  MemoryKind,
  MessageRole,
} from '../types.js';
import { buildExtractionSystemPrompt, formatTranscript } from './prompt.js';

export interface ExtractorFnInput {
  turns: Array<{ role: MessageRole; content: string }>;
  referenceDate: string;
  alreadySavedContents?: string[];
}

export type ExtractorFn = (input: ExtractorFnInput) => Promise<ExtractionResult>;

const VALID_KINDS = new Set<MemoryKind>([
  'fact',
  'event',
  'decision',
  'preference',
  'goal',
  'relationship',
  'feeling',
  'identity',
]);

const VALID_DURABILITIES = new Set<MemoryDurability>([
  'permanent',
  'long_term',
  'short_term',
  'ephemeral',
]);

const VALID_ENTITY_TYPES = new Set<EntityType>([
  'person',
  'organization',
  'place',
  'project',
  'thing',
  'concept',
]);

const SUBQ_PRICE_INPUT_PER_1M = 0.10;
const SUBQ_PRICE_OUTPUT_PER_1M = 0.50;

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function normalizeDate(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const m = val.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function parseExtractionJson(rawText: string): {
  conversation_summary: string | null;
  memories: ExtractedMemory[];
} {
  const cleaned = stripMarkdownFences(rawText);
  const parsed = JSON.parse(cleaned) as {
    conversation_summary?: unknown;
    memories?: unknown[];
  };

  const summary =
    typeof parsed.conversation_summary === 'string' && parsed.conversation_summary.trim()
      ? parsed.conversation_summary.trim()
      : null;

  const rawMemories = Array.isArray(parsed.memories) ? parsed.memories : [];
  const memories: ExtractedMemory[] = [];

  for (const item of rawMemories) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const content = typeof rec.content === 'string' ? rec.content.trim() : '';
    if (!content) continue;

    const kind = VALID_KINDS.has(rec.kind as MemoryKind)
      ? (rec.kind as MemoryKind)
      : 'fact';
    const durability = VALID_DURABILITIES.has(rec.durability as MemoryDurability)
      ? (rec.durability as MemoryDurability)
      : 'long_term';
    const emotional_weight =
      typeof rec.emotional_weight === 'number' && !Number.isNaN(rec.emotional_weight)
        ? clamp(rec.emotional_weight, 0, 1)
        : 0.2;
    const emotion_label =
      typeof rec.emotion_label === 'string' && rec.emotion_label.trim()
        ? rec.emotion_label.trim().toLowerCase()
        : 'neutral';
    const certainty =
      typeof rec.certainty === 'number' && !Number.isNaN(rec.certainty)
        ? clamp(rec.certainty, 0, 1)
        : 1.0;
    const event_date = normalizeDate(rec.event_date);

    const rawEnts = Array.isArray(rec.entities) ? rec.entities : [];
    const entities = rawEnts
      .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
      .map((e) => ({
        name: typeof e.name === 'string' ? e.name.trim() : '',
        type: VALID_ENTITY_TYPES.has(e.type as EntityType)
          ? (e.type as EntityType)
          : ('concept' as EntityType),
        role: typeof e.role === 'string' && e.role.trim() ? e.role.trim() : null,
      }))
      .filter((e) => e.name.length > 0);

    memories.push({
      content,
      kind,
      durability,
      emotional_weight,
      emotion_label,
      certainty,
      event_date,
      entities,
    });
  }

  return { conversation_summary: summary, memories };
}

export function createSubQExtractor(options: {
  apiKey: string;
  model?: string;
  reasoningEffort?: 'low' | 'medium' | 'high';
  endpoint?: string;
}): ExtractorFn {
  const model = options.model ?? 'subq-savant-1.4';
  const reasoningEffort = options.reasoningEffort ?? 'low';
  const endpoint = options.endpoint ?? 'https://api.subq.ai/v1/chat/completions';

  return async ({ turns, referenceDate, alreadySavedContents = [] }) => {
    if (!options.apiKey.trim()) {
      throw new Error('Missing SUBQ_API_KEY for Step 1 episodic extraction');
    }

    const systemPrompt = buildExtractionSystemPrompt(referenceDate, alreadySavedContents);
    const userPrompt = formatTranscript(turns);
    const started = Date.now();

    // Note: SubQ Savant requires omitting `temperature` (fixed at 1); reasoning is always on.
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        reasoning_effort: reasoningEffort,
      }),
    });

    const latencyMs = Date.now() - started;
    const data = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };

    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status} ${res.statusText}`;
      throw new Error(`SubQ extraction failed (${model}): ${msg}`);
    }

    const rawText = (data.choices?.[0]?.message?.content ?? '').trim();
    const parsed = parseExtractionJson(rawText);

    const inputTokens = data.usage?.prompt_tokens ?? 0;
    const outputTokens = data.usage?.completion_tokens ?? 0;
    const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    const costUsd =
      (inputTokens / 1_000_000) * SUBQ_PRICE_INPUT_PER_1M +
      (outputTokens / 1_000_000) * SUBQ_PRICE_OUTPUT_PER_1M;

    return {
      conversation_summary: parsed.conversation_summary,
      memories: parsed.memories,
      usage: {
        inputTokens,
        outputTokens,
        reasoningTokens,
        costUsd: Number(costUsd.toFixed(6)),
        latencyMs,
      },
    };
  };
}
