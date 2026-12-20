import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { executeAgentTool } from '../src/agent/tools.js';

const TEST_DB_URL =
  process.env.TEST_SLICE2_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/ridgy_slice2_test';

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

test('Slice 2 integration: Todos CRUD, due-reminder idempotency, Push subscription, and agent tools (web_search, create_todo, list_todos, complete_todo)', async () => {
  await ensureTestDatabase(TEST_DB_URL);

  const setupPool = new Pool({ connectionString: TEST_DB_URL });
  await setupPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await setupPool.end();

  const ctx = await buildApp({
    config: {
      databaseUrl: TEST_DB_URL,
      geminiApiKey: '',
    },
    autoScheduleConsolidation: false,
    autoScheduleReminders: false,
    embedder: async (texts) => texts.map(() => Array(768).fill(0.01)),
  });

  try {
    // 1. Register user
    const regRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'slice2@ridgy.test',
        password: 'supersecretpassword',
        displayName: 'Brian',
      },
    });
    assert.equal(regRes.statusCode, 201);
    const { token, user } = regRes.json();
    const authHeaders = { authorization: `Bearer ${token}` };

    // 2. REST CRUD: Create todo with reminder in the past (due now)
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/todos',
      headers: authHeaders,
      payload: {
        title: 'Call Roanoke designer studio',
        notes: 'Bring LVP samples',
        priority: 'high',
        domain: 'work',
        dueAt: pastIso,
        remindAt: pastIso,
      },
    });
    assert.equal(createRes.statusCode, 201);
    const todo = createRes.json().todo;
    assert.equal(todo.status, 'open');
    assert.equal(todo.priority, 'high');
    assert.equal(todo.remindedAt, null);

    // 3. Due-reminder processing marks reminded_at atomically and never double-fires
    const firstTick = await ctx.todosService.processDueReminders(new Date());
    assert.equal(firstTick.processed, 1);

    const secondTick = await ctx.todosService.processDueReminders(new Date());
    assert.equal(secondTick.processed, 0);

    // 4. Push subscription lifecycle
    const subRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: authHeaders,
      payload: {
        endpoint: 'https://push.example.test/sub/123',
        keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-key' },
        userAgent: 'TestBrowser',
      },
    });
    assert.equal(subRes.statusCode, 201);

    const cfgRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/push/config',
      headers: authHeaders,
    });
    assert.equal(cfgRes.statusCode, 200);
    assert.equal(cfgRes.json().subscriptionCount, 1);

    // 5. Agent tools: web_search + create_todo + list_todos + complete_todo
    const toolServices = {
      memoryService: ctx.memoryService,
      todosService: ctx.todosService,
      calendarService: ctx.calendarService,
      gmailService: ctx.gmailService,
      docsService: ctx.docsService,
      mandrelService: ctx.mandrelService,
      plannerService: ctx.plannerService,
    };
    const toolCtx = {
      userId: user.id,
      memoryConversationId: '00000000-0000-0000-0000-000000000000',
      modelTier: 'hydrogen' as const,
      gmailSendEnabled: false,
      mandrelEnabled: false,
      mandrelDefaultProject: null,
      defaultTimezone: 'America/New_York',
      onReportCreated: () => {},
      escalateToNeon: async (p: string) => p,
      webSearch: async (query: string) => ({
        query,
        summary: 'Verified live search summary for Roanoke interior designers',
        sources: [{ title: 'Roanoke Design Studio', url: 'https://roanokedesign.example' }],
      }),
    };

    const searchRes = await executeAgentTool(
      'web_search',
      { query: 'small interior design studios Roanoke VA' },
      toolServices,
      toolCtx
    );
    assert.equal(searchRes.ok, true);
    assert.equal((searchRes.sources as unknown[]).length, 1);

    const agentCreate = await executeAgentTool(
      'create_todo',
      { title: 'Send PDF playbook to Brian', priority: 'normal', domain: 'work' },
      toolServices,
      toolCtx
    );
    assert.equal(agentCreate.ok, true);
    const createdId = (agentCreate.todo as { id: string }).id;

    const agentList = await executeAgentTool(
      'list_todos',
      { status: 'open' },
      toolServices,
      toolCtx
    );
    assert.equal(agentList.ok, true);
    assert.equal(agentList.count, 2);

    const agentComplete = await executeAgentTool(
      'complete_todo',
      { todo_id: createdId },
      toolServices,
      toolCtx
    );
    assert.equal(agentComplete.ok, true);
    assert.equal((agentComplete.todo as { status: string }).status, 'done');
  } finally {
    await ctx.close();
  }
});
