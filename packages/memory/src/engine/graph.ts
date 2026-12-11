/**
 * Ridgy Step 3 — Entity Resolution, 5-Typed-Edge Rules & Agent Context Briefing Formatter.
 * Locked Baseline (Decision 35fb2697), ported from eval-harness/src/graph.mjs.
 */

import type { EntityRow, EntityType, RawEntityMention, RecallStoryItem } from '../types.js';

const SELF_NAMES = new Set(['user', 'the user', 'me', 'self']);
const SELF_ROLES = new Set(['user', 'self', 'the user', 'speaker']);
const GENERIC_ENTITIES = new Set([
  'dealers',
  'friends',
  'family',
  'customers',
  'clients',
  'team',
  'doctors',
  'instructors',
  'providers',
  'company',
  'storage company',
  'local writing center',
  'community center',
  'online learning platform',
]);

const ROLE_STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'user', 'users',
  'contact', 'person', 'place', 'project', 'tool', 'app', 'used', 'current',
  'earlier', 'new', 'old', 'main', 'local', 'major', 'about', 'into',
]);

export const SUPERSEDE_RE =
  /\b(shelved|replaced|starting fresh|switched from|moved from|no longer|hard .* cutoff|changed .* last name|instead of)\b/i;

export function normalizeText(str: string | null | undefined): string {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function roleTokens(role: string | null | undefined): string[] {
  if (!role) return [];
  return normalizeText(role)
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !ROLE_STOP.has(w));
}

export function isSelfEntity(
  ent: { name?: string; type?: string; role?: string | null },
  selfNames: string[] = []
): boolean {
  const n = normalizeText(ent?.name);
  const r = normalizeText(ent?.role);
  if (SELF_NAMES.has(n)) return true;
  if (ent?.type === 'person' && SELF_ROLES.has(r)) return true;
  if (selfNames.length > 0 && (ent?.type === 'person' || !ent?.type)) {
    for (const raw of selfNames) {
      const s = normalizeText(raw);
      if (!s) continue;
      if (n === s) return true;
      // Also match local-part / first token of email or handle (e.g. "brian@..." -> "brian")
      const firstTok = s.split(/[@._\s-]+/)[0];
      if (firstTok && firstTok.length >= 2 && n === firstTok) return true;
    }
  }
  return false;
}

export function isGenericEntity(ent: { name?: string }): boolean {
  return GENERIC_ENTITIES.has(normalizeText(ent?.name));
}

export function shouldSkipEntity(
  ent: RawEntityMention,
  selfNames: string[] = []
): boolean {
  if (!ent?.name?.trim()) return true;
  return isSelfEntity(ent, selfNames) || isGenericEntity(ent);
}

/**
 * Determine if an incoming entity mention's role is compatible with an existing
 * canonical entity's accumulated roles.
 * - Non-person entities merge by (normalized_name, entity_type).
 * - Missing role on either side merges conservatively (e.g. "Sherrie").
 * - Person entities with disjoint role tokens SPLIT cleanly (e.g. 2 Ricks, 2 Chrises).
 */
export function rolesCompatible(
  existingRoles: string[],
  incomingRole: string | null | undefined,
  incomingType: EntityType
): boolean {
  if (incomingType !== 'person') return true;
  const inToks = roleTokens(incomingRole);
  if (inToks.length === 0) return true;
  const exToks = new Set(existingRoles.flatMap((r) => roleTokens(r)));
  if (exToks.size === 0) return true;
  return inToks.some((t) => exToks.has(t));
}

export function contentKeywords(text: string): Set<string> {
  return new Set(
    normalizeText(text)
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 5 && !ROLE_STOP.has(w))
  );
}

export function countSharedTopicWords(a: string, b: string): number {
  const kwA = contentKeywords(a);
  const kwB = contentKeywords(b);
  let shared = 0;
  for (const w of kwA) {
    if (kwB.has(w)) shared++;
  }
  return shared;
}

export function shouldSupersede(
  newer: { content: string; conversation_id: string | null; captured_at: Date },
  older: { content: string; durability: string; conversation_id: string | null; captured_at: Date },
  explicitHint?: string
): boolean {
  const hasSignal = Boolean(explicitHint?.trim()) || SUPERSEDE_RE.test(newer.content);
  if (!hasSignal) return false;
  if (newer.captured_at.getTime() < older.captured_at.getTime()) return false;

  const isSameConv =
    Boolean(newer.conversation_id) && newer.conversation_id === older.conversation_id;
  if (older.durability === 'permanent' && !isSameConv && !explicitHint?.trim()) {
    return false;
  }

  const shared = countSharedTopicWords(
    explicitHint ? `${newer.content} ${explicitHint}` : newer.content,
    older.content
  );
  return shared >= 2;
}

/**
 * Detect when a newer `identity` memory enriches/replaces an earlier thinner identity stub
 * so Core Identity doesn't accumulate overlapping duplicates.
 */
export function isIdentityEnrichment(
  newer: { kind: string; content: string; captured_at: Date },
  older: { kind: string; content: string; captured_at: Date },
  similarity: number
): boolean {
  if (newer.kind !== 'identity' || older.kind !== 'identity') return false;
  if (newer.captured_at.getTime() < older.captured_at.getTime()) return false;
  if (newer.content.trim().length < older.content.trim().length * 0.9) return false;
  if (similarity >= 0.72) return true;
  return countSharedTopicWords(newer.content, older.content) >= 3;
}

export function cosineSimilarity(a: number[] | null, b: number[] | null): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function formatStoryBriefing(
  label: string,
  matchedEntities: EntityRow[],
  affiliationsByEntityId: Map<string, string[]>,
  story: RecallStoryItem[]
): string {
  if (story.length === 0) {
    return `No connected memories found for "${label}".`;
  }

  const lines: string[] = [];
  lines.push(`### Memory Briefing: ${label}`);

  if (matchedEntities.length > 0) {
    lines.push('');
    lines.push('**Who / What is involved:**');
    for (const e of matchedEntities) {
      const roleStr = e.roles.length > 0 ? ` — ${e.roles.join('; ')}` : '';
      const affs = affiliationsByEntityId.get(e.id) ?? [];
      const affStr = affs.length > 0 ? ` [affiliated with: ${affs.join(', ')}]` : '';
      lines.push(`- **${e.canonical_name}** (${e.entity_type})${roleStr}${affStr}`);
    }
  }

  const currentTruth = story.filter((x) => !x.isSuperseded);
  const historical = story.filter((x) => x.isSuperseded);

  lines.push('');
  lines.push('**Story & Current Context (chronological):**');
  for (const item of currentTruth) {
    const m = item.memory;
    const capturedIso = m.captured_at.toISOString().slice(0, 10);
    const dateTag = m.event_date ? `[${m.event_date}]` : `[captured ${capturedIso}]`;
    const bandTag =
      item.decayBand === 'dormant'
        ? ' (recalled from dormant)'
        : item.phase === 'upcoming' && item.daysToEvent !== null
        ? ` (UPCOMING in ${Math.ceil(item.daysToEvent)}d)`
        : item.phase === 'event_day'
        ? ' (TODAY)'
        : '';
    const toneTag =
      m.emotional_weight >= 0.6
        ? ` [tone: ${m.emotion_label}, weight ${m.emotional_weight}]`
        : '';
    const whyNote = item.hasCausalTrigger ? ' (linked to emotional trigger)' : '';
    lines.push(`- ${dateTag}${bandTag}${toneTag} ${m.content}${whyNote}`);
  }

  if (historical.length > 0) {
    lines.push('');
    lines.push('**Earlier / Superseded History (background only — do not treat as current):**');
    for (const item of historical) {
      lines.push(`- ~~${item.memory.content}~~ *(superseded)*`);
    }
  }

  return lines.join('\n');
}
