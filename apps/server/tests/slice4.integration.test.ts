import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { chunkText } from '../src/modules/docs/extract.js';
import { buildAgentToolDeclarations, executeAgentTool } from '../src/agent/tools.js';

const TEST_DB_URL =
  process.env.TEST_SLICE4_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/ridgy_slice4_test';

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

test('Document chunker splits long text with overlap and preserves content', () => {
  const longText = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: Elias Wilf LVP SKU-${100 + i} price $3.${i % 10}9/sqft.`).join('\n\n');
  const chunks = chunkText(longText, 500, 80);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks[0].includes('SKU-100'));
  assert.ok(chunks[chunks.length - 1].includes('SKU-129'));
});

test('Slice 4 integration: Docs upload, hybrid search, docs_* agent tools, and Mandrel Bridge gating', async () => {
  await ensureTestDatabase(TEST_DB_URL);

  const setupPool = new Pool({ connectionString: TEST_DB_URL });
  await setupPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await setupPool.end();

  const tmpStorageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ridgy-slice4-docs-'));

  const ctx = await buildApp({
    config: {
      databaseUrl: TEST_DB_URL,
      geminiApiKey: '',
      storageBackend: 'local',
      localStorageDir: tmpStorageDir,
    },
    autoScheduleConsolidation: false,
    autoScheduleReminders: false,
    embedder: async () => Array(768).fill(0.02),
  });

  try {
    const regRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'slice4@ridgy.test',
        password: 'supersecretpassword',
        displayName: 'Brian',
      },
    });
    assert.equal(regRes.statusCode, 201);
    const { token, user } = regRes.json();
    const authHeaders = { authorization: `Bearer ${token}` };

    // 1. Upload a CSV price sheet via multipart /api/docs/upload
    const boundary = '----RidgyDocsBoundary';
    const csvBody = [
      'SKU,Collection,Style,PricePerSqFt,WearLayer',
      'EW-401,CoreTech Pro,Roanoke Oak LVP,3.49,20mil',
      'EW-402,CoreTech Pro,Blue Ridge Hickory,3.79,22mil',
    ].join('\n');
    const multipart = Buffer.from(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="domain"',
        '',
        'work',
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="elias-wilf-lvp-prices.csv"',
        'Content-Type: text/csv',
        '',
        csvBody,
        `--${boundary}--`,
        '',
      ].join('\r\n')
    );

    const uploadRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/docs/upload',
      headers: {
        ...authHeaders,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipart,
    });
    assert.equal(uploadRes.statusCode, 201);
    const doc = uploadRes.json().document;
    assert.equal(doc.filename, 'elias-wilf-lvp-prices.csv');
    assert.equal(doc.domain, 'work');
    assert.equal(doc.chunkCount, 1);
    assert.equal(doc.hasOriginalFile, true);
    assert.match(String(doc.fileUrl), /^\/api\/docs\/.+\/content\?exp=\d+&sig=[a-f0-9]+$/);

    // 1b. Original file is served via signed URL (inline & download) and rejects unsigned unauth requests
    const unauthContentRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/docs/${doc.id}/content`,
    });
    assert.equal(unauthContentRes.statusCode, 401);

    const signedInlineRes = await ctx.app.inject({
      method: 'GET',
      url: doc.fileUrl,
    });
    assert.equal(signedInlineRes.statusCode, 200);
    assert.equal(signedInlineRes.body, csvBody);
    assert.match(String(signedInlineRes.headers['content-type']), /text\/csv/);
    assert.match(
      String(signedInlineRes.headers['content-disposition']),
      /^inline; filename="elias-wilf-lvp-prices\.csv"$/
    );

    const signedDownloadRes = await ctx.app.inject({
      method: 'GET',
      url: `${doc.fileUrl}&download=1`,
    });
    assert.equal(signedDownloadRes.statusCode, 200);
    assert.match(
      String(signedDownloadRes.headers['content-disposition']),
      /^attachment; filename="elias-wilf-lvp-prices\.csv"$/
    );

    const bearerContentRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/docs/${doc.id}/content`,
      headers: authHeaders,
    });
    assert.equal(bearerContentRes.statusCode, 200);
    assert.equal(bearerContentRes.body, csvBody);

    // 2. Hybrid search via REST
    const searchRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/docs/search',
      headers: authHeaders,
      payload: { query: 'Roanoke Oak 20mil price' },
    });
    assert.equal(searchRes.statusCode, 200);
    assert.equal(searchRes.json().hits.length, 1);
    assert.match(searchRes.json().hits[0].content, /3\.49/);

    // 3. Agent tools: docs_list, docs_search, docs_read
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
      mandrelDefaultProject: 'ridgy',
      defaultTimezone: 'America/New_York',
      onReportCreated: () => {},
      escalateToNeon: async (p: string) => p,
      webSearch: async (q: string) => ({ query: q, summary: '', sources: [] }),
    };

    const listTool = await executeAgentTool('docs_list', {}, toolServices, toolCtx);
    assert.equal(listTool.ok, true);
    assert.equal(listTool.count, 1);

    const readTool = await executeAgentTool(
      'docs_read',
      { document_id: doc.id },
      toolServices,
      toolCtx
    );
    assert.equal(readTool.ok, true);
    assert.match(String(readTool.text), /Blue Ridge Hickory/);

    // 4. Mandrel tool declarations gated by mandrelEnabled
    const offDecls = buildAgentToolDeclarations('hydrogen', { mandrelEnabled: false });
    assert.equal(offDecls.some((d) => d.name === 'mandrel_briefing'), false);

    const onDecls = buildAgentToolDeclarations('hydrogen', { mandrelEnabled: true });
    assert.equal(onDecls.some((d) => d.name === 'mandrel_briefing'), true);
    assert.equal(onDecls.some((d) => d.name === 'mandrel_search'), true);
    assert.equal(onDecls.some((d) => d.name === 'mandrel_store'), true);

    const refusedMandrel = await executeAgentTool('mandrel_briefing', {}, toolServices, toolCtx);
    assert.equal(refusedMandrel.ok, false);
    assert.match(String(refusedMandrel.error), /disabled/i);

    // 5. Settings reflects doc count & mandrelEnabled toggle
    const settingsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: authHeaders,
    });
    assert.equal(settingsRes.statusCode, 200);
    assert.equal(settingsRes.json().docs.documentCount, 1);
    assert.equal(settingsRes.json().mandrel.enabled, false);

    // 6. Deleting document removes DB record and stored object
    const deleteRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/docs/${doc.id}`,
      headers: authHeaders,
    });
    assert.equal(deleteRes.statusCode, 204);

    const deletedContentRes = await ctx.app.inject({
      method: 'GET',
      url: doc.fileUrl,
    });
    assert.equal(deletedContentRes.statusCode, 404);
  } finally {
    await ctx.close();
    await fs.rm(tmpStorageDir, { recursive: true, force: true });
  }
});
