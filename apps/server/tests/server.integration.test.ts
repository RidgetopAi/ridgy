import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import type { ChatStreamEvent } from '@ridgy/shared';
import { buildApp } from '../src/app.js';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/ridgy_server_test';

async function ensureTestDatabase(dbUrl: string): Promise<void> {
  const url = new URL(dbUrl);
  const dbName = url.pathname.replace(/^\//, '');
  url.pathname = '/postgres';
  const adminPool = new Pool({ connectionString: url.toString() });
  try {
    const res = await adminPool.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (res.rowCount === 0) {
      await adminPool.query(`CREATE DATABASE "${dbName}" TEMPLATE template0`);
    }
  } finally {
    await adminPool.end();
  }
}

function parseSseBody(body: string): ChatStreamEvent[] {
  return body
    .split('\n\n')
    .map((block) => block.split('\n').find((l) => l.startsWith('data: ')))
    .filter((l): l is string => Boolean(l))
    .map((l) => JSON.parse(l.slice(6)) as ChatStreamEvent);
}

test('End-to-end Slice 1 server: auth, threads, MRP SSE + inline report, save/pin, Neon escalation, batched compaction, memory briefing, voice STT', async () => {
  await ensureTestDatabase(TEST_DB_URL);

  const setupPool = new Pool({ connectionString: TEST_DB_URL });
  await setupPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await setupPool.end();

  const ctx = await buildApp({
    config: {
      databaseUrl: TEST_DB_URL,
      geminiApiKey: '', // deterministic mock mode
      compactionWindowSize: 2, // 2N = 4 turns triggers batched compaction
    },
    autoScheduleConsolidation: false,
    // Deterministic 768d embedder for offline test reliability
    embedder: async (texts) => texts.map(() => Array(768).fill(0.01)),
  });

  try {
    // 1. Health check
    const healthRes = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(healthRes.statusCode, 200);
    const health = healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.models.helium, 'gemini-4-helium');
    assert.equal(health.models.neon, 'gemini-4-neon');

    // 2. Register + /me
    const regRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'brian@ridgy.test',
        password: 'supersecretpassword',
        displayName: 'Brian',
      },
    });
    assert.equal(regRes.statusCode, 201);
    const session = regRes.json();
    assert.ok(session.token.startsWith('rdg_'));
    const authHeaders = { authorization: `Bearer ${session.token}` };

    const meRes = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: authHeaders });
    assert.equal(meRes.statusCode, 200);
    assert.equal(meRes.json().user.email, 'brian@ridgy.test');

    // 3. Create thread
    const createThreadRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: authHeaders,
      payload: { domain: 'dev' },
    });
    assert.equal(createThreadRes.statusCode, 201);
    const thread = createThreadRes.json().thread;
    assert.equal(thread.domain, 'dev');
    assert.equal(thread.title, 'New Thread');

    // 4. Stream turn #1 (Helium + inline report via "report" keyword in mock mode)
    const turn1Res = await ctx.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/messages`,
      headers: authHeaders,
      payload: { text: 'Give me a report on Slice 1 architecture', modelTier: 'helium' },
    });
    assert.equal(turn1Res.statusCode, 200);
    const events1 = parseSseBody(turn1Res.body);
    assert.ok(events1.some((e) => e.type === 'mrp_started' && e.modelTier === 'helium'));
    assert.ok(events1.some((e) => e.type === 'report_created'));
    const completed1 = events1.find((e) => e.type === 'mrp_completed');
    assert.ok(completed1 && completed1.type === 'mrp_completed');
    assert.equal(completed1.mrp.seq, 1);
    assert.equal(completed1.mrp.reports.length, 1);
    assert.equal(completed1.compacted, false);

    // Verify auto-title happened on turn 1
    const threadsAfter1 = (
      await ctx.app.inject({ method: 'GET', url: '/api/threads', headers: authHeaders })
    ).json().threads;
    assert.equal(threadsAfter1[0].title, 'Give me a report on Slice 1 architecture');

    // 5. Save/Pin MRP #1 with a note and verify /api/mrps/saved
    const pinRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/mrps/${completed1.mrp.id}`,
      headers: authHeaders,
      payload: { saved: true, savedNote: 'Key architecture summary' },
    });
    assert.equal(pinRes.statusCode, 200);
    assert.equal(pinRes.json().mrp.saved, true);
    assert.equal(pinRes.json().mrp.savedNote, 'Key architecture summary');

    const savedRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/mrps/saved',
      headers: authHeaders,
    });
    assert.equal(savedRes.statusCode, 200);
    assert.equal(savedRes.json().mrps.length, 1);

    // 6. Stream turn #2 with explicit Neon escalation
    const turn2Res = await ctx.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/messages`,
      headers: authHeaders,
      payload: { text: 'Analyze cache invalidation tradeoffs', modelTier: 'neon' },
    });
    const events2 = parseSseBody(turn2Res.body);
    const completed2 = events2.find((e) => e.type === 'mrp_completed');
    assert.ok(completed2 && completed2.type === 'mrp_completed');
    assert.equal(completed2.mrp.modelTier, 'neon');
    assert.equal(completed2.mrp.model, 'gemini-4-neon');
    assert.equal(completed2.compacted, false);

    // 7. Turns #3 (legacy 'hydrogen' alias normalized to 'helium') and #4 -> at turn 4 (2N = 4), batched compaction triggers for seqs 1..2!
    const turn3Res = await ctx.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/messages`,
      headers: authHeaders,
      payload: { text: 'Turn 3 message', modelTier: 'hydrogen' },
    });
    assert.equal(turn3Res.statusCode, 200);
    const completed3 = parseSseBody(turn3Res.body).find((e) => e.type === 'mrp_completed');
    assert.ok(completed3 && completed3.type === 'mrp_completed');
    assert.equal(completed3.mrp.modelTier, 'helium');
    assert.equal(completed3.mrp.model, 'gemini-4-helium');
    assert.equal(completed3.compacted, false);

    const turn4Res = await ctx.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/messages`,
      headers: authHeaders,
      payload: { text: 'Turn 4 message' },
    });
    const completed4 = parseSseBody(turn4Res.body).find((e) => e.type === 'mrp_completed');
    assert.ok(completed4 && completed4.type === 'mrp_completed');
    assert.equal(completed4.compacted, true);

    const threadsAfter4 = (
      await ctx.app.inject({ method: 'GET', url: '/api/threads', headers: authHeaders })
    ).json().threads;
    assert.equal(threadsAfter4[0].summaryThroughSeq, 2);
    assert.ok(threadsAfter4[0].summary && threadsAfter4[0].summary.length > 0);

    // All 4 MRPs remain lossless in Postgres!
    const mrpsRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/threads/${thread.id}/mrps`,
      headers: authHeaders,
    });
    assert.equal(mrpsRes.json().mrps.length, 4);

    // 8. Passive Briefing endpoint works & turns were recorded into @ridgy/memory
    const briefingRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/memory/briefing',
      headers: authHeaders,
    });
    assert.equal(briefingRes.statusCode, 200);
    assert.equal(typeof briefingRes.json().text, 'string');

    // 9. Voice STT multipart upload endpoint
    const boundary = '----RidgyTestBoundary';
    const fakeAudio = Buffer.from('OggS-fake-audio-payload');
    const multipartBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.webm"\r\nContent-Type: audio/webm\r\n\r\n`
      ),
      fakeAudio,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const sttRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/voice/transcribe',
      headers: {
        ...authHeaders,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipartBody,
    });
    assert.equal(sttRes.statusCode, 200);
    assert.ok(sttRes.json().text.length > 0);
    assert.ok(sttRes.json().model.includes('gemini-4-helium'));

    // 10. Thread renaming, whitespace rejection, and preserving custom titles on turn 1
    const blankRenameRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/threads/${thread.id}`,
      headers: authHeaders,
      payload: { title: '   ' },
    });
    assert.equal(blankRenameRes.statusCode, 400);

    const renameRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/threads/${thread.id}`,
      headers: authHeaders,
      payload: { title: '  Architecture Review  ', domain: 'work' },
    });
    assert.equal(renameRes.statusCode, 200);
    assert.equal(renameRes.json().thread.title, 'Architecture Review');
    assert.equal(renameRes.json().thread.domain, 'work');

    const namedThreadRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: authHeaders,
      payload: { title: 'Day Job — Q4 Accounts', domain: 'work' },
    });
    assert.equal(namedThreadRes.statusCode, 201);
    const namedThread = namedThreadRes.json().thread;
    assert.equal(namedThread.title, 'Day Job — Q4 Accounts');

    await ctx.app.inject({
      method: 'POST',
      url: `/api/threads/${namedThread.id}/messages`,
      headers: authHeaders,
      payload: { text: 'First message should not overwrite custom thread title' },
    });
    const threadsAfterNamed = (
      await ctx.app.inject({ method: 'GET', url: '/api/threads', headers: authHeaders })
    ).json().threads;
    const reloadedNamed = threadsAfterNamed.find((t: { id: string }) => t.id === namedThread.id);
    assert.equal(reloadedNamed.title, 'Day Job — Q4 Accounts');
  } finally {
    await ctx.close();
  }
});
