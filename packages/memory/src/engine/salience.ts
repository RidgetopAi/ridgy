/**
 * Ridgy Step 2 — Deterministic Salience, Emotion & Wall-Clock Decay Engine.
 * Locked Baseline (Decision f09f33df), ported 1:1 from eval-harness/src/salience.mjs.
 */

import type { DecayBand, MemoryDurability, MemoryKind, RawEntityMention } from '../types.js';

export interface DecayConfig {
  durabilityBase: Record<MemoryDurability, number>;
  kindBonus: Record<MemoryKind, number>;
  emotionThreshold: number;
  emotionSalienceBoost: number;
  emotionHalfLifeMultiplier: number;
  personalEntityBonus: number;
  halfLifeDays: Record<MemoryDurability, number>;
  restingFloor: Record<MemoryDurability, number>;
  upcomingUrgencyWindowDays: number;
  upcomingUrgencyBoost: number;
  postEventShortTermHalfLife: number;
  reinforcementHalfLifeFactor: number;
  reinforcementBoost: number;
  activeThreshold: number;
  dormantThreshold: number;
}

export const DEFAULT_DECAY_CONFIG: DecayConfig = {
  durabilityBase: {
    permanent: 0.78,
    long_term: 0.56,
    short_term: 0.48,
    ephemeral: 0.24,
  },
  kindBonus: {
    identity: 0.09,
    relationship: 0.09,
    decision: 0.08,
    event: 0.06,
    fact: 0.05,
    goal: 0.04,
    preference: 0.04,
    feeling: 0.03,
  },
  emotionThreshold: 0.35,
  emotionSalienceBoost: 0.40,
  emotionHalfLifeMultiplier: 2.5,
  personalEntityBonus: 0.05,
  halfLifeDays: {
    permanent: 365,
    long_term: 120,
    short_term: 12,
    ephemeral: 2,
  },
  restingFloor: {
    permanent: 0.60,
    long_term: 0.10,
    short_term: 0.04,
    ephemeral: 0.02,
  },
  upcomingUrgencyWindowDays: 7,
  upcomingUrgencyBoost: 0.18,
  postEventShortTermHalfLife: 4,
  reinforcementHalfLifeFactor: 1.65,
  reinforcementBoost: 0.12,
  activeThreshold: 0.55,
  dormantThreshold: 0.20,
};

export interface SalienceInput {
  durability?: MemoryDurability;
  kind?: MemoryKind;
  emotional_weight?: number;
  certainty?: number;
  event_date?: string | null;
  referenceDate?: string | null;
  entities?: RawEntityMention[];
}

export interface InitialSalienceResult {
  s0: number;
  excessEmo: number;
  breakdown: {
    durabilityBase: number;
    kindBonus: number;
    emotionBonus: number;
    entityBonus: number;
    certaintyMultiplier: number;
  };
}

export interface StrengthResult {
  strength: number;
  s0: number;
  floor: number;
  effectiveHalfLifeDays: number;
  status: DecayBand;
  phase: 'normal' | 'reinforced' | 'upcoming' | 'event_day' | 'post_event';
  isFutureEvent: boolean;
  daysUntilEventAtCapture: number | null;
  daysToEvent: number | null;
  recallCount: number;
  breakdown: InitialSalienceResult['breakdown'];
}

const MS_PER_DAY = 86_400_000;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function parseIsoDateUtc(str: string | null | undefined): number | null {
  if (!str || typeof str !== 'string') return null;
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(ts) ? null : ts;
}

export function toIsoDateUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function hasPersonalEntity(entities?: RawEntityMention[]): boolean {
  if (!Array.isArray(entities) || entities.length === 0) return false;
  return entities.some((e) => e?.type === 'person' || Boolean(e?.role));
}

export function computeInitialSalience(
  memory: SalienceInput,
  cfg: DecayConfig = DEFAULT_DECAY_CONFIG
): InitialSalienceResult {
  const dur = memory.durability ?? 'long_term';
  const kind = memory.kind ?? 'fact';
  const emo = typeof memory.emotional_weight === 'number' ? clamp(memory.emotional_weight, 0, 1) : 0.2;
  const cert = typeof memory.certainty === 'number' ? clamp(memory.certainty, 0, 1) : 1.0;

  const base = cfg.durabilityBase[dur] ?? cfg.durabilityBase.long_term;
  const kindB = cfg.kindBonus[kind] ?? 0.04;

  const excessEmo =
    Math.max(0, emo - cfg.emotionThreshold) / Math.max(0.01, 1 - cfg.emotionThreshold);
  const emoB = excessEmo * cfg.emotionSalienceBoost;
  const entB = hasPersonalEntity(memory.entities) ? cfg.personalEntityBonus : 0;

  const rawBeforeCert = clamp(base + kindB + emoB + entB, 0, 1);
  const certMultiplier = 0.4 + 0.6 * cert;
  const s0 = clamp(rawBeforeCert * certMultiplier, 0.05, 1.0);

  return {
    s0: Number(s0.toFixed(4)),
    excessEmo: Number(excessEmo.toFixed(4)),
    breakdown: {
      durabilityBase: base,
      kindBonus: kindB,
      emotionBonus: Number(emoB.toFixed(4)),
      entityBonus: entB,
      certaintyMultiplier: Number(certMultiplier.toFixed(4)),
    },
  };
}

export function computeStrengthAt(
  memory: SalienceInput,
  daysElapsed = 0,
  cfg: DecayConfig = DEFAULT_DECAY_CONFIG,
  reinforcementDays: number[] = []
): StrengthResult {
  const t = Math.max(0, Number(daysElapsed) || 0);
  const dur = memory.durability ?? 'long_term';
  const cert = typeof memory.certainty === 'number' ? clamp(memory.certainty, 0, 1) : 1.0;

  const { s0, excessEmo, breakdown } = computeInitialSalience(memory, cfg);
  const floor = cfg.restingFloor[dur] ?? cfg.restingFloor.long_term;

  const refTs = parseIsoDateUtc(memory.referenceDate);
  const eventTs = parseIsoDateUtc(memory.event_date);
  let daysUntilEventAtCapture: number | null = null;
  let isFutureEvent = false;
  if (refTs !== null && eventTs !== null) {
    daysUntilEventAtCapture = Math.round((eventTs - refTs) / MS_PER_DAY);
    isFutureEvent = daysUntilEventAtCapture > 0;
  }

  const activeRecalls = (reinforcementDays || [])
    .filter((d) => typeof d === 'number' && d >= 0 && d <= t)
    .sort((a, b) => a - b);
  const recallCount = activeRecalls.length;
  const lastRecallDay = recallCount > 0 ? activeRecalls[recallCount - 1] : 0;

  const baseHL = cfg.halfLifeDays[dur] ?? cfg.halfLifeDays.long_term;
  const emoProtection = 1 + excessEmo * cfg.emotionHalfLifeMultiplier;
  const certHLFactor = 0.5 + 0.5 * cert;
  const recallHLFactor = Math.pow(cfg.reinforcementHalfLifeFactor, recallCount);
  let effectiveHalfLifeDays = baseHL * emoProtection * certHLFactor * recallHLFactor;

  const peakStrength = clamp(s0 + recallCount * cfg.reinforcementBoost, floor, 1.0);

  let strength = peakStrength;
  let phase: StrengthResult['phase'] = recallCount > 0 ? 'reinforced' : 'normal';
  const daysToEvent =
    isFutureEvent && daysUntilEventAtCapture !== null ? daysUntilEventAtCapture - t : null;

  if (isFutureEvent && daysUntilEventAtCapture !== null) {
    if (t <= daysUntilEventAtCapture) {
      const remaining = daysUntilEventAtCapture - t;
      let urgency = 0;
      if (remaining <= cfg.upcomingUrgencyWindowDays) {
        const proximity = 1 - remaining / Math.max(1, cfg.upcomingUrgencyWindowDays);
        urgency = proximity * cfg.upcomingUrgencyBoost;
      }
      strength = clamp(peakStrength + urgency, floor, 1.0);
      phase = remaining === 0 ? 'event_day' : 'upcoming';
    } else {
      const decayOrigin = Math.max(daysUntilEventAtCapture, lastRecallDay);
      const decayDays = Math.max(0, t - decayOrigin);
      if (dur === 'short_term') {
        effectiveHalfLifeDays =
          cfg.postEventShortTermHalfLife * emoProtection * certHLFactor * recallHLFactor;
      }
      const decayFactor = Math.pow(0.5, decayDays / Math.max(0.5, effectiveHalfLifeDays));
      strength = floor + (peakStrength - floor) * decayFactor;
      phase = 'post_event';
    }
  } else {
    const decayDays = Math.max(0, t - lastRecallDay);
    const decayFactor = Math.pow(0.5, decayDays / Math.max(0.5, effectiveHalfLifeDays));
    strength = floor + (peakStrength - floor) * decayFactor;
  }

  strength = clamp(strength, 0, 1);

  let status: DecayBand = 'fading';
  if (strength >= cfg.activeThreshold) status = 'active';
  else if (strength < cfg.dormantThreshold) status = 'dormant';

  return {
    strength: Number(strength.toFixed(4)),
    s0,
    floor,
    effectiveHalfLifeDays: Number(effectiveHalfLifeDays.toFixed(1)),
    status,
    phase,
    isFutureEvent,
    daysUntilEventAtCapture,
    daysToEvent,
    recallCount,
    breakdown,
  };
}

/**
 * Convenience wrapper for persisted Postgres MemoryRows at wall-clock `now`.
 */
export function computeLiveStrength(
  memory: {
    durability: MemoryDurability;
    kind: MemoryKind;
    emotional_weight: number;
    certainty: number;
    event_date: string | null;
    captured_at: Date;
    recall_timestamps?: Date[];
    entities?: RawEntityMention[];
  },
  now: Date = new Date(),
  cfg: DecayConfig = DEFAULT_DECAY_CONFIG
): StrengthResult {
  const capturedMs = memory.captured_at.getTime();
  const daysElapsed = Math.max(0, (now.getTime() - capturedMs) / MS_PER_DAY);
  const reinforcementDays = (memory.recall_timestamps ?? [])
    .map((ts) => (ts.getTime() - capturedMs) / MS_PER_DAY)
    .filter((d) => d >= 0 && d <= daysElapsed);

  return computeStrengthAt(
    {
      durability: memory.durability,
      kind: memory.kind,
      emotional_weight: memory.emotional_weight,
      certainty: memory.certainty,
      event_date: memory.event_date,
      referenceDate: toIsoDateUtc(memory.captured_at),
      entities: memory.entities,
    },
    daysElapsed,
    cfg,
    reinforcementDays
  );
}
