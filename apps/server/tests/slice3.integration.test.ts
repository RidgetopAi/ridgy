import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { decryptToken, encryptToken } from '../src/modules/google/token-crypto.js';
import { buildAgentToolDeclarations, executeAgentTool } from '../src/agent/tools.js';

const TEST_DB_URL =
  process.env.TEST_SLICE3_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/ridgy_slice3_test';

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

test('Token AES-256-GCM encryption roundtrip', () => {
  const secret = 'test-encryption-secret-key';
  const enc = encryptToken('ya29.sample-refresh-token-12345', secret);
  assert.notEqual(enc, 'ya29.sample-refresh-token-12345');
  assert.equal(decryptToken(enc, secret), 'ya29.sample-refresh-token-12345');
});

test('Slice 3 integration: Settings inventory, draft-only gmail_send guard, multi-account Google resolution', async () => {
  await ensureTestDatabase(TEST_DB_URL);

  const setupPool = new Pool({ connectionString: TEST_DB_URL });
  await setupPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await setupPool.end();

  const ctx = await buildApp({
    config: {
      databaseUrl: TEST_DB_URL,
      geminiApiKey: '',
      tokenEncryptionKey: 'slice3-test-secret',
    },
    autoScheduleConsolidation: false,
    autoScheduleReminders: false,
    embedder: async (texts) => texts.map(() => Array(768).fill(0.01)),
  });

  try {
    const regRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'slice3@ridgy.test',
        password: 'supersecretpassword',
        displayName: 'Brian',
      },
    });
    assert.equal(regRes.statusCode, 201);
    const { token, user } = regRes.json();
    const authHeaders = { authorization: `Bearer ${token}` };

    // 1. Settings default: gmailSendEnabled MUST be false (draft-only mode)
    const getRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: authHeaders,
    });
    assert.equal(getRes.statusCode, 200);
    const status = getRes.json();
    assert.equal(status.settings.gmailSendEnabled, false);
    assert.equal(status.models.helium, 'gemini-4-helium');
    assert.deepEqual(status.google.accounts, []);

    // 2. gmail_send tool is omitted from declarations when disabled and refused if called directly
    const draftOnlyDecls = buildAgentToolDeclarations('helium', { gmailSendEnabled: false });
    assert.equal(
      draftOnlyDecls.some((d) => d.name === 'gmail_send'),
      false
    );
    assert.equal(
      draftOnlyDecls.some((d) => d.name === 'gmail_create_draft'),
      true
    );

    const enabledDecls = buildAgentToolDeclarations('helium', { gmailSendEnabled: true });
    assert.equal(
      enabledDecls.some((d) => d.name === 'gmail_send'),
      true
    );

    const refusedSend = await executeAgentTool(
      'gmail_send',
      { to: 'test@example.com', subject: 'Hi', body: 'Hello' },
      {
        memoryService: ctx.memoryService,
        todosService: ctx.todosService,
        calendarService: ctx.calendarService,
        gmailService: ctx.gmailService,
        docsService: ctx.docsService,
        mandrelService: ctx.mandrelService,
        plannerService: ctx.plannerService,
      },
      {
        userId: user.id,
        memoryConversationId: '00000000-0000-0000-0000-000000000000',
        modelTier: 'helium',
        gmailSendEnabled: false,
        mandrelEnabled: false,
        mandrelDefaultProject: null,
        defaultTimezone: 'America/New_York',
        onReportCreated: () => {},
        escalateToNeon: async (p) => p,
        webSearch: async (q) => ({ query: q, summary: '', sources: [] }),
      }
    );
    assert.equal(refusedSend.ok, false);
    assert.match(String(refusedSend.error), /draft-only/i);

    // 3. Toggle gmailSendEnabled via PATCH /api/settings and turn back off
    const onRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: authHeaders,
      payload: { gmailSendEnabled: true },
    });
    assert.equal(onRes.statusCode, 200);
    assert.equal(onRes.json().settings.gmailSendEnabled, true);

    const offRes = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: authHeaders,
      payload: { gmailSendEnabled: false },
    });
    assert.equal(offRes.json().settings.gmailSendEnabled, false);

    // 4. Multi-account Google resolution (Work + Personal)
    const encAccess = encryptToken('fake-access', 'slice3-test-secret');
    const encRefresh = encryptToken('fake-refresh', 'slice3-test-secret');
    const future = new Date(Date.now() + 3600_000);

    await ctx.pool.query(
      `INSERT INTO google_accounts (user_id, email, label, is_primary, access_token_enc, refresh_token_enc, token_expires_at, scopes)
       VALUES
         ($1, 'brianj@ridgetopai.net', 'Work', TRUE, $2, $3, $4, ARRAY['calendar','gmail']),
         ($1, 'beaulieu08100@gmail.com', 'Personal', FALSE, $2, $3, $4, ARRAY['calendar','gmail'])`,
      [user.id, encAccess, encRefresh, future]
    );

    const allAccounts = await ctx.googleAuthService.resolveAccounts(user.id, undefined, 'all');
    assert.equal(allAccounts.length, 2);

    const primaryOnly = await ctx.googleAuthService.resolveAccounts(user.id, undefined, 'primary');
    assert.equal(primaryOnly.length, 1);
    assert.equal(primaryOnly[0].email, 'brianj@ridgetopai.net');

    const byLabel = await ctx.googleAuthService.resolveAccounts(user.id, 'personal', 'all');
    assert.equal(byLabel.length, 1);
    assert.equal(byLabel[0].email, 'beaulieu08100@gmail.com');

    // 5. Account authError surfaces in /api/settings and disconnect removes the account cleanly
    await ctx.pool.query(
      `UPDATE google_accounts
       SET last_auth_error = 'Token expired (invalid_grant)', last_auth_error_at = NOW()
       WHERE email = 'beaulieu08100@gmail.com'`
    );
    const afterErrRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: authHeaders,
    });
    assert.equal(afterErrRes.statusCode, 200);
    const personalAcc = afterErrRes
      .json()
      .google.accounts.find((a: { email: string }) => a.email === 'beaulieu08100@gmail.com');
    assert.ok(personalAcc);
    assert.match(String(personalAcc.authError), /invalid_grant/);
    assert.ok(personalAcc.authErrorAt);

    const discRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/google/accounts/${personalAcc.id}`,
      headers: authHeaders,
    });
    assert.equal(discRes.statusCode, 204);
    const remaining = await ctx.googleAuthService.listAccounts(user.id);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].email, 'brianj@ridgetopai.net');
  } finally {
    await ctx.close();
  }
});
