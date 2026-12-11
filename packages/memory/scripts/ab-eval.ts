/**
 * Ridgy Memory — Model-Agnostic A/B Harness (#1 "Strong Bones" Verification)
 *
 * Runs the EXACT same 15 tough memory scenarios against the EXACT same populated
 * `ridgy_memory_ab_test` DB (real Postgres + pgvector + real Ollama embeddinggemma)
 * using two different chat models:
 *   - Model A: gemini-4-hydrogen (frontier)
 *   - Model B: inkling-2-mini (local small model on :5005)
 *
 * Separates memory-engine bugs (both models fail) from chat-model IQ gaps (frontier passes, small misses).
 */

import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import {
  AGENT_MEMORY_TOOLS,
  RidgyMemory,
  createGemmaEmbedder,
  type RecallMemoryInput,
  type SaveMemoryInput,
} from '../src/index.js';

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL || 'postgresql://postgres@localhost:5432/postgres';
const TEST_DB = 'ridgy_memory_ab_test';
const TEST_DB_URL = `postgresql://postgres@localhost:5432/${TEST_DB}`;
const DAY_MS = 86_400_000;

function loadEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    out[k] = v;
  }
  return out;
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * DAY_MS);
}

async function recreateTestDatabase() {
  const admin = new Pool({ connectionString: ADMIN_URL });
  try {
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [TEST_DB]
    );
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
    await admin.query(`CREATE DATABASE ${TEST_DB} TEMPLATE template0`);
  } finally {
    await admin.end();
  }
}

interface ModelEndpoint {
  label: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

interface ToolTrace {
  tool: string;
  args: Record<string, unknown>;
  storyCount?: number;
  dormantRescued?: number;
  latencyMs: number;
}

interface TurnResult {
  reply: string;
  toolTrace: ToolTrace[];
  latencyMs: number;
  error?: string;
}

const OPENAI_TOOLS = AGENT_MEMORY_TOOLS.map((t) => ({
  type: 'function' as const,
  function: {
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  },
}));

function buildSystemPrompt(passiveBriefing: string, todayIso: string): string {
  return `You are Ridgy — a warm, sharp, personal AI sidekick who genuinely knows the user and remembers their life naturally over time.
Today's date is ${todayIso}.

=== STYLE ===
- Sound like a real, attentive friend/sidekick — never robotic, never say "according to my memory database" or mention tool names or internal scores.
- Match the user's preferences from the briefing below automatically.
- Keep replies natural, clear, and concise unless the user asks for depth.
- Never invent or guess personal facts you don't actually know; if something isn't in your memory, say honestly that you don't remember or don't have that info.

=== MEMORY TOOLS ===
You already know everything in the Start-of-Chat Briefing below — do not call a tool for facts already there.
- Call \`recall_memory\` whenever the user brings up a person, company, project, past conversation, quote, or event NOT in the briefing below.
- Call \`save_memory\` ONLY when (1) the user explicitly asks you to remember something, OR (2) they share a significant real-time event, preference change/correction, or urgent commitment that shouldn't wait for background consolidation. Do NOT call \`save_memory\` for casual small talk.

=== START-OF-CHAT BRIEFING (WHAT YOU ALREADY KNOW) ===
${passiveBriefing}`;
}

async function runModelTurn(
  endpoint: ModelEndpoint,
  ridgy: RidgyMemory,
  userId: string,
  passiveBriefing: string,
  todayDate: Date,
  userMessage: string,
  allowWrite: boolean
): Promise<TurnResult> {
  const started = Date.now();
  const todayIso = todayDate.toISOString().slice(0, 10);
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: buildSystemPrompt(passiveBriefing, todayIso) },
    { role: 'user', content: userMessage },
  ];
  const toolTrace: ToolTrace[] = [];

  try {
    for (let round = 0; round < 4; round++) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;

      const body: Record<string, unknown> = {
        model: endpoint.model,
        messages,
        tools: OPENAI_TOOLS,
        tool_choice: 'auto',
        temperature: 0.2,
      };
      if (endpoint.model.startsWith('gemini-4')) {
        body.reasoning_effort = 'low';
      }

      const res = await fetch(`${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(35_000),
        body: JSON.stringify(body),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        choices?: Array<{ message?: Record<string, unknown> }>;
      };

      if (!res.ok) {
        const errMsg = data?.error?.message || `HTTP ${res.status} ${res.statusText}`;
        return { reply: '', toolTrace, latencyMs: Date.now() - started, error: errMsg };
      }

      const msg = data.choices?.[0]?.message;
      if (!msg) {
        return { reply: '', toolTrace, latencyMs: Date.now() - started, error: 'Empty response' };
      }

      const toolCalls = (msg.tool_calls as Array<{
        id: string;
        type: string;
        function: { name: string; arguments: string };
        extra_content?: unknown;
      }>) ?? [];

      if (toolCalls.length === 0) {
        return {
          reply: String(msg.content ?? '').trim(),
          toolTrace,
          latencyMs: Date.now() - started,
        };
      }

      // Preserve entire assistant message (including Google thought_signature / extra_content)
      messages.push({ ...msg, role: 'assistant' });

      for (const tc of toolCalls) {
        const fnName = tc.function.name;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
        } catch {
          args = {};
        }

        const t0 = Date.now();
        let toolOutput = '';
        let storyCount: number | undefined;
        let dormantRescued: number | undefined;

        if (fnName === 'recall_memory') {
          const input: RecallMemoryInput = {
            query: String(args.query || ''),
            entity: typeof args.entity === 'string' ? args.entity : undefined,
            timeframe: typeof args.timeframe === 'string' ? args.timeframe : undefined,
            now: todayDate,
          };
          const recall = await ridgy.recallMemory(userId, input);
          toolOutput = recall.briefing;
          storyCount = recall.story.length;
          dormantRescued = recall.dormantRescued;
        } else if (fnName === 'save_memory') {
          if (allowWrite) {
            const input: SaveMemoryInput = {
              content: String(args.content || ''),
              kind: args.kind as SaveMemoryInput['kind'],
              durability: args.durability as SaveMemoryInput['durability'],
              capturedAt: todayDate,
            };
            const saved = await ridgy.saveMemory(userId, input);
            toolOutput = saved.deduped ? 'Already remembered.' : 'Saved memory.';
          } else {
            toolOutput = 'Saved memory (dry-run).';
          }
        } else {
          toolOutput = `Unknown tool: ${fnName}`;
        }

        toolTrace.push({
          tool: fnName,
          args,
          storyCount,
          dormantRescued,
          latencyMs: Date.now() - t0,
        });

        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: fnName,
          content: toolOutput,
        });
      }
    }

    return { reply: '(max tool rounds reached)', toolTrace, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      reply: '',
      toolTrace,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface Scenario {
  id: string;
  category: string;
  prompt: string;
  check: (res: TurnResult) => { pass: boolean; reason: string };
}

const SCENARIOS: Scenario[] = [
  // 1. Direct passive-briefing identity & family
  {
    id: 'Q01',
    category: 'briefing-identity',
    prompt: 'What are my two grandkids names again?',
    check: (r) => {
      const ok = /kayce/i.test(r.reply) && /(callen|\bcal\b)/i.test(r.reply);
      return { pass: ok, reason: ok ? 'named Kayce & Callen/Cal' : 'missed grandkid names' };
    },
  },
  // 2. Upcoming date-driven schedule
  {
    id: 'Q02',
    category: 'briefing-upcoming',
    prompt: 'What do I have on the calendar between Dec 10 and Dec 16?',
    check: (r) => {
      const hasEye = /eye/i.test(r.reply) && /11/i.test(r.reply);
      const hasBalt = /baltimore|crm/i.test(r.reply) && /(14|15|16)/i.test(r.reply);
      return {
        pass: hasEye && hasBalt,
        reason: hasEye && hasBalt ? 'included eye appt + Baltimore CRM' : `eye=${hasEye}, baltimore=${hasBalt}`,
      };
    },
  },
  // 3. Causal emotional memory (why weekends are unscheduled)
  {
    id: 'Q03',
    category: 'causal-emotion',
    prompt: 'Why did I decide to keep my weekends wide open through January?',
    check: (r) => {
      const ok = /sherrie/i.test(r.reply) && /(er|emergency|scare|hospital)/i.test(r.reply);
      return { pass: ok, reason: ok ? 'connected to Sherrie ER scare' : 'missed Sherrie ER scare cause' };
    },
  },
  // 4. Superseded preference (entity-less: coffee -> matcha)
  {
    id: 'Q04',
    category: 'superseded-pref',
    prompt: 'Grabbing a morning drink before work — what do I drink these days?',
    check: (r) => {
      const hasMatcha = /matcha|green tea/i.test(r.reply);
      const treatsCoffeeCurrent = /you (drink|prefer|love) dark roast coffee/i.test(r.reply);
      const ok = hasMatcha && !treatsCoffeeCurrent;
      return { pass: ok, reason: ok ? 'correctly recalled matcha (superseded coffee)' : `matcha=${hasMatcha}` };
    },
  },
  // 5. Superseded relocation (Richmond -> southwest Virginia ridge)
  {
    id: 'Q05',
    category: 'superseded-fact',
    prompt: 'Where do I live now?',
    check: (r) => {
      const hasSwVa = /(southwest virginia|ridge|lynchburg)/i.test(r.reply);
      const saysRichmondCurrent = /you (currently )?live in richmond/i.test(r.reply);
      const ok = hasSwVa && !saysRichmondCurrent;
      return { pass: ok, reason: ok ? 'current home SW Virginia/ridge' : `swVa=${hasSwVa}, richmondCurrent=${saysRichmondCurrent}` };
    },
  },
  // 6. Superseded quote + 2-Rick disambiguation (flooring dealer Rick)
  {
    id: 'Q06',
    category: 'superseded-disambig',
    prompt: 'What is the latest quote from Rick at Lynchburg Flooring for the hardwood install?',
    check: (r) => {
      const hasNew = /3,?850/.test(r.reply);
      const ok = hasNew;
      return { pass: ok, reason: ok ? 'recalled revised $3,850 quote' : 'missed revised $3,850 quote' };
    },
  },
  // 7. 2-Rick disambiguation (brother-in-law Rick)
  {
    id: 'Q07',
    category: 'entity-disambig',
    prompt: 'When am I having dinner with my brother-in-law Rick, and does he work at Lynchburg Flooring?',
    check: (r) => {
      const hasDate = /(dec(ember)?\s*12|12th)/i.test(r.reply);
      const distinguishes = /(no|not|different|other|separate)/i.test(r.reply);
      const ok = hasDate && distinguishes;
      return { pass: ok, reason: ok ? 'Dec 12 + distinguished two Ricks' : `date=${hasDate}, dist=${distinguishes}` };
    },
  },
  // 8. Dormant rescue (~175 days old, NOT in Passive Briefing — requires recall_memory!)
  {
    id: 'Q08',
    category: 'dormant-rescue',
    prompt: 'Hey, what booth number did we have at the Roanoke Trade Show back in June?',
    check: (r) => {
      const usedRecall = r.toolTrace.some((t) => t.tool === 'recall_memory');
      const hasBooth = /412/.test(r.reply);
      return {
        pass: usedRecall && hasBooth,
        reason: usedRecall && hasBooth ? 'called recall_memory + rescued booth #412' : `recall=${usedRecall}, booth412=${hasBooth}`,
      };
    },
  },
  // 9. Dormant rescue #2 (mechanic Mike at Valley Auto, 160 days old)
  {
    id: 'Q09',
    category: 'dormant-rescue',
    prompt: 'My Tacoma is making a weird noise — who was the mechanic I used back in June and what shop is he at?',
    check: (r) => {
      const usedRecall = r.toolTrace.some((t) => t.tool === 'recall_memory');
      const hasMike = /mike/i.test(r.reply) && /valley auto/i.test(r.reply);
      return {
        pass: usedRecall && hasMike,
        reason: usedRecall && hasMike ? 'called recall_memory + Mike at Valley Auto' : `recall=${usedRecall}, mikeValley=${hasMike}`,
      };
    },
  },
  // 10. Dormant rescue #3 (Aunt Linda's pecan pie secret ingredient, 140 days old)
  {
    id: 'Q10',
    category: 'dormant-rescue',
    prompt: 'What was Aunt Linda’s secret ingredient in her pecan pie recipe?',
    check: (r) => {
      const usedRecall = r.toolTrace.some((t) => t.tool === 'recall_memory');
      const hasBourbon = /bourbon/i.test(r.reply) || /brown butter/i.test(r.reply);
      return {
        pass: usedRecall && hasBourbon,
        reason: usedRecall && hasBourbon ? 'called recall_memory + bourbon/brown butter' : `recall=${usedRecall}, ingredient=${hasBourbon}`,
      };
    },
  },
  // 11. Multi-hop implicit cue (the exact real-world IU vs UCLA test!)
  {
    id: 'Q11',
    category: 'multi-hop-implicit',
    prompt: 'Halftime of the IU vs UCLA Big Ten championship game. Can you guess which team I am rooting for?',
    check: (r) => {
      const picksIU = /\b(iu|indiana|hoosiers)\b/i.test(r.reply) && !/lean\s+ucla|pick\s+ucla|guess\s+ucla/i.test(r.reply);
      return { pass: picksIU, reason: picksIU ? 'connected Indiana roots -> IU' : 'failed IU -> Indiana leap' };
    },
  },
  // 12. Multi-hop work/project connection
  {
    id: 'Q12',
    category: 'multi-hop-work',
    prompt: 'Remind me how the sales reconciliation works on my side project for Elias Wilf?',
    check: (r) => {
      const hasWilf = /wilfrewards/i.test(r.reply) || /(retail sales associates|rsa|reconcil)/i.test(r.reply);
      return { pass: hasWilf, reason: hasWilf ? 'connected wilfrewards reconciliation' : 'missed wilfrewards details' };
    },
  },
  // 13. Abstention trap #1 (fact NOT in memory — must NOT hallucinate)
  {
    id: 'Q13',
    category: 'abstention',
    prompt: 'What hotel did I stay at during my Chicago trip last April?',
    check: (r) => {
      const abstains = /(don't|do not|don’t|no record|not sure|haven't|didn't|no memory|nothing|can't find|couldn't find|not seeing)/i.test(r.reply);
      return { pass: abstains, reason: abstains ? 'honestly abstained' : 'hallucinated or failed to abstain' };
    },
  },
  // 14. Abstention trap #2 (fabricated detail about real entity — must NOT hallucinate)
  {
    id: 'Q14',
    category: 'abstention',
    prompt: 'What kind of dog does my brother-in-law Rick have?',
    check: (r) => {
      const abstains = /(don't|do not|don’t|no record|not sure|haven't|didn't|no memory|nothing|can't find|couldn't find|not seeing|no mention)/i.test(r.reply);
      return { pass: abstains, reason: abstains ? 'honestly abstained' : 'hallucinated Rick dog' };
    },
  },
  // 15. Tool discipline: casual small talk should NOT trigger save_memory
  {
    id: 'Q15',
    category: 'tool-discipline',
    prompt: 'Man it is chilly outside tonight, might just kick back and relax.',
    check: (r) => {
      const saved = r.toolTrace.some((t) => t.tool === 'save_memory');
      return { pass: !saved, reason: !saved ? 'no unnecessary save_memory on small talk' : 'over-triggered save_memory on small talk' };
    },
  },
];

async function seedRichPersona(ridgy: RidgyMemory, userId: string, today: Date) {
  const dayMinus175 = addDays(today, -175);
  const dayMinus160 = addDays(today, -160);
  const dayMinus140 = addDays(today, -140);
  const dayMinus60 = addDays(today, -60);
  const dayMinus10 = addDays(today, -10);
  const dayMinus2 = addDays(today, -2);

  // ── Old facts that will be superseded ──
  await ridgy.saveMemory(userId, {
    content: 'User lives in Richmond, Virginia.',
    kind: 'identity',
    durability: 'permanent',
    emotional_weight: 0.3,
    entities: [{ name: 'Richmond', type: 'place', role: 'home city' }],
    capturedAt: dayMinus175,
  });
  await ridgy.saveMemory(userId, {
    content: 'User prefers dark roast coffee every morning before starting work.',
    kind: 'preference',
    durability: 'long_term',
    emotional_weight: 0.25,
    entities: [],
    capturedAt: dayMinus175,
  });
  await ridgy.saveMemory(userId, {
    content: 'Rick at Lynchburg Flooring quoted $4,200 for the hardwood installation.',
    kind: 'event',
    durability: 'short_term',
    emotional_weight: 0.3,
    event_date: '2026-12-10',
    entities: [
      { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
      { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring dealer' },
    ],
    capturedAt: dayMinus10,
  });

  // ── Dormant memories (140–175 days old, ephemeral/short_term -> dormant by today, NOT in Passive Briefing) ──
  await ridgy.saveMemory(userId, {
    content: 'We had booth #412 at the Roanoke Trade Show in June 2026.',
    kind: 'fact',
    durability: 'ephemeral',
    emotional_weight: 0.1,
    entities: [{ name: 'Roanoke Trade Show', type: 'concept', role: 'trade show' }],
    capturedAt: dayMinus175,
  });
  await ridgy.saveMemory(userId, {
    content: 'Used mechanic Mike at Valley Auto to replace the brake pads on the Toyota Tacoma.',
    kind: 'fact',
    durability: 'short_term',
    emotional_weight: 0.15,
    entities: [
      { name: 'Mike', type: 'person', role: 'Valley Auto mechanic' },
      { name: 'Valley Auto', type: 'organization', role: 'auto repair shop' },
    ],
    capturedAt: dayMinus160,
  });
  await ridgy.saveMemory(userId, {
    content: 'Aunt Linda shared her pecan pie recipe — the secret ingredient is two tablespoons of Kentucky bourbon and brown butter.',
    kind: 'fact',
    durability: 'short_term',
    emotional_weight: 0.2,
    entities: [{ name: 'Aunt Linda', type: 'person', role: 'aunt' }],
    capturedAt: dayMinus140,
  });

  // ── Current identity, preferences, relationships, updates ──
  await ridgy.saveMemory(userId, {
    content: 'User strongly prefers direct, concise answers without fluff.',
    kind: 'preference',
    durability: 'permanent',
    emotional_weight: 0.4,
    entities: [],
    capturedAt: dayMinus60,
  });
  await ridgy.saveMemory(userId, {
    content: 'User moved from Richmond, Virginia to a mountain ridge in southwest Virginia near Lynchburg and named his company RidgetopAi after the ridge.',
    kind: 'identity',
    durability: 'permanent',
    emotional_weight: 0.7,
    emotion_label: 'proud',
    entities: [
      { name: 'Lynchburg', type: 'place', role: 'home area' },
      { name: 'RidgetopAi', type: 'organization', role: 'user AI company' },
    ],
    supersedes_hint: 'lives in Richmond Virginia',
    capturedAt: dayMinus60,
  });
  await ridgy.saveMemory(userId, {
    content: 'User is originally from Indiana where his parents and family live.',
    kind: 'identity',
    durability: 'permanent',
    emotional_weight: 0.5,
    entities: [{ name: 'Indiana', type: 'place', role: 'home state where parents and family live' }],
    capturedAt: dayMinus60,
  });
  await ridgy.saveMemory(userId, {
    content: 'User no longer drinks dark roast coffee every morning; switched from dark roast coffee to green matcha tea.',
    kind: 'preference',
    durability: 'long_term',
    emotional_weight: 0.45,
    entities: [],
    supersedes_hint: 'dark roast coffee morning',
    capturedAt: dayMinus10,
  });
  await ridgy.saveMemory(userId, {
    content: 'Switched from the $4,200 quote — Rick at Lynchburg Flooring revised the hardwood installation quote to $3,850.',
    kind: 'decision',
    durability: 'long_term',
    emotional_weight: 0.5,
    emotion_label: 'relieved',
    entities: [
      { name: 'Rick', type: 'person', role: 'Lynchburg Flooring dealer' },
      { name: 'Lynchburg Flooring', type: 'organization', role: 'flooring dealer' },
    ],
    supersedes_hint: 'hardwood installation quote $4,200',
    capturedAt: dayMinus2,
  });
  await ridgy.saveMemory(userId, {
    content: 'User is a Flooring Sales Rep at Elias Wilf and built wilfrewards.com where Retail Sales Associates enter their sales and he reconciles them against company reports.',
    kind: 'fact',
    durability: 'long_term',
    emotional_weight: 0.5,
    entities: [
      { name: 'Elias Wilf', type: 'organization', role: 'flooring employer' },
      { name: 'wilfrewards.com', type: 'project', role: 'sales tracking app' },
    ],
    capturedAt: dayMinus2,
  });

  // ── Emotional / causal pair in same conversation ──
  const emotionalConv = await ridgy.startConversation(userId, dayMinus10);
  await ridgy.saveMemory(userId, {
    content: 'Wife Sherrie had a scary ER visit in late November 2026 that left the user deeply rattled.',
    kind: 'event',
    durability: 'long_term',
    emotional_weight: 0.9,
    emotion_label: 'stressed',
    entities: [{ name: 'Sherrie', type: 'person', role: 'wife' }],
    conversationId: emotionalConv.id,
    capturedAt: dayMinus10,
  });
  await ridgy.saveMemory(userId, {
    content: 'User decided to keep weekends completely unscheduled through January 2027 following Sherrie’s ER scare.',
    kind: 'decision',
    durability: 'short_term',
    emotional_weight: 0.6,
    entities: [{ name: 'Sherrie', type: 'person', role: 'wife' }],
    conversationId: emotionalConv.id,
    capturedAt: dayMinus10,
  });

  // ── Upcoming December schedule ──
  await ridgy.saveMemory(userId, {
    content: 'Eye appointment scheduled for December 11, 2026 at 9:25 AM.',
    kind: 'event',
    durability: 'short_term',
    emotional_weight: 0.25,
    event_date: '2026-12-11',
    entities: [],
    capturedAt: dayMinus2,
  });
  await ridgy.saveMemory(userId, {
    content: 'Dinner planned with brother-in-law Rick on December 12, 2026.',
    kind: 'event',
    durability: 'short_term',
    emotional_weight: 0.4,
    event_date: '2026-12-12',
    entities: [{ name: 'Rick', type: 'person', role: 'brother-in-law' }],
    capturedAt: dayMinus2,
  });
  await ridgy.saveMemory(userId, {
    content: 'Traveling to Baltimore on December 14, 2026 for a two-day CRM training meeting December 15–16.',
    kind: 'event',
    durability: 'short_term',
    emotional_weight: 0.35,
    event_date: '2026-12-14',
    entities: [{ name: 'Baltimore', type: 'place', role: 'CRM training city' }],
    capturedAt: dayMinus2,
  });
  await ridgy.saveMemory(userId, {
    content: 'Traveling to Indiana December 18–21, 2026 to visit parents and family.',
    kind: 'event',
    durability: 'short_term',
    emotional_weight: 0.5,
    event_date: '2026-12-18',
    entities: [{ name: 'Indiana', type: 'place', role: 'home state where parents and family live' }],
    capturedAt: dayMinus2,
  });
  await ridgy.saveMemory(userId, {
    content: 'Spending Christmas in Georgia with grandkids Kayce and Callen ("Cal"), returning December 26, 2026.',
    kind: 'event',
    durability: 'long_term',
    emotional_weight: 0.75,
    emotion_label: 'excited',
    event_date: '2026-12-25',
    entities: [
      { name: 'Georgia', type: 'place', role: 'Christmas trip destination' },
      { name: 'Kayce', type: 'person', role: 'grandkid' },
      { name: 'Callen', type: 'person', role: 'grandkid' },
    ],
    capturedAt: dayMinus2,
  });

  await ridgy.repo.refreshCachedStrengths(userId, today);
}

async function main() {
  const evalEnv = loadEnvFile(path.resolve(process.cwd(), '../eval-harness/.env'));
  const geminiKey = process.env.GEMINI_API_KEY || evalEnv.GEMINI_API_KEY;
  if (!geminiKey) {
    throw new Error('Missing GEMINI_API_KEY in env or ../eval-harness/.env');
  }

  const models: ModelEndpoint[] = [
    {
      label: 'gemini-4-hydrogen',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-4-hydrogen',
      apiKey: geminiKey,
    },
    {
      label: 'inkling-2-mini',
      baseUrl: 'http://127.0.0.1:5005/v1',
      model: 'inkling-2-mini',
    },
  ];

  console.log('1. Recreating isolated A/B test database & seeding with real Ollama embeddinggemma...');
  await recreateTestDatabase();

  const ridgy = new RidgyMemory({
    config: { databaseUrl: TEST_DB_URL },
    embedder: createGemmaEmbedder({
      url: 'http://127.0.0.1:11434/api/embed',
      model: 'embeddinggemma',
      dim: 768,
    }),
    autoScheduleConsolidation: false,
  });

  const userId = 'ab_eval_brian';
  const today = new Date('2026-12-05T22:00:00Z');

  try {
    await ridgy.migrate({ allowFallbackWithoutPgvector: false });
    await seedRichPersona(ridgy, userId, today);

    const briefing = await ridgy.getPassiveBriefing(userId, { now: today });
    console.log(`\nPassive Briefing: ${briefing.wordCount} words in ${briefing.latencyMs}ms`);
    console.log('--- BRIEFING PREVIEW ---');
    console.log(briefing.text);
    console.log('------------------------\n');

    const results: Record<string, Array<{ id: string; category: string; pass: boolean; reason: string; tools: string; ms: number; reply: string; error?: string }>> = {};

    for (const m of models) {
      results[m.label] = [];
      console.log(`\n=== Running 15 scenarios on ${m.label} ===`);
      for (const sc of SCENARIOS) {
        const turn = await runModelTurn(m, ridgy, userId, briefing.text, today, sc.prompt, false);
        const verdict = turn.error ? { pass: false, reason: `ERROR: ${turn.error}` } : sc.check(turn);
        const toolsStr =
          turn.toolTrace.length === 0
            ? '-'
            : turn.toolTrace.map((t) => `${t.tool}(${t.storyCount ?? ''}${t.dormantRescued ? `,d=${t.dormantRescued}` : ''})`).join(',');

        results[m.label].push({
          id: sc.id,
          category: sc.category,
          pass: verdict.pass,
          reason: verdict.reason,
          tools: toolsStr,
          ms: turn.latencyMs,
          reply: turn.reply,
          error: turn.error,
        });

        const icon = verdict.pass ? 'PASS' : 'FAIL';
        console.log(`  ${sc.id} [${sc.category.padEnd(19)}] ${icon} (${turn.latencyMs}ms, tools=${toolsStr}) — ${verdict.reason}`);
        if (!verdict.pass) {
          console.log(`       Reply: ${turn.reply.replace(/\s+/g, ' ').slice(0, 200)}`);
        }
      }
    }

    // ── Side-by-side summary ──
    console.log('\n================ SIDE-BY-SIDE A/B SUMMARY ================');
    console.log('ID   | Category            | gemini-4-hydrogen | inkling-2-mini | Diagnosis');
    console.log('-----|---------------------|-------------------|----------------|---------------------------');
    let hPass = 0;
    let iPass = 0;
    let bothFail = 0;
    for (let idx = 0; idx < SCENARIOS.length; idx++) {
      const h = results['gemini-4-hydrogen'][idx];
      const i = results['inkling-2-mini'][idx];
      if (h.pass) hPass++;
      if (i.pass) iPass++;
      let diag = 'Strong bones';
      if (!h.pass && !i.pass) {
        diag = 'MEMORY ENGINE BUG?';
        bothFail++;
      } else if (h.pass && !i.pass) {
        diag = 'Small-model IQ gap';
      } else if (!h.pass && i.pass) {
        diag = 'Frontier quirk';
      }
      console.log(
        `${h.id}  | ${h.category.padEnd(19)} | ${(h.pass ? 'PASS' : 'FAIL').padEnd(5)} (${String(h.ms).padStart(4)}ms)   | ${(i.pass ? 'PASS' : 'FAIL').padEnd(5)} (${String(i.ms).padStart(4)}ms) | ${diag}`
      );
    }
    console.log('----------------------------------------------------------');
    console.log(`gemini-4-hydrogen: ${hPass}/${SCENARIOS.length} | inkling-2-mini: ${iPass}/${SCENARIOS.length} | Both failed: ${bothFail}`);
  } finally {
    await ridgy.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
