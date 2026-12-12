import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import {
  AttachmentValidationError,
  resolveImageMimeType,
} from '../src/modules/attachments/attachments.service.js';
import { buildConversationContents } from '../src/agent/gemini-client.js';

const TEST_DB_URL =
  process.env.TEST_SLICE5_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/ridgy_slice5_test';

// Minimal valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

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

test('resolveImageMimeType supports standard & mobile HEIC images and rejects non-images', () => {
  assert.deepEqual(resolveImageMimeType('sample.jpg', 'image/jpeg'), {
    mimeType: 'image/jpeg',
    ext: '.jpg',
  });
  assert.deepEqual(resolveImageMimeType('IMG_4021.HEIC', 'application/octet-stream'), {
    mimeType: 'image/heic',
    ext: '.heic',
  });
  assert.deepEqual(resolveImageMimeType('display.webp', 'image/webp'), {
    mimeType: 'image/webp',
    ext: '.webp',
  });
  assert.throws(
    () => resolveImageMimeType('notes.txt', 'text/plain'),
    AttachmentValidationError
  );
});

test('buildConversationContents includes inlineData parts for current turn images', () => {
  const contents = buildConversationContents(
    [
      {
        id: 'm1',
        threadId: 't1',
        seq: 1,
        userText: 'Check this plank',
        assistantText: 'Looks like white oak LVP.',
        attachments: [
          {
            id: 'a1',
            filename: 'oak-sample.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 1234,
            url: '/api/attachments/a1/content',
            createdAt: new Date().toISOString(),
          },
        ],
        reports: [],
        saved: false,
        savedNote: null,
        model: 'gemini-4-hydrogen',
        modelTier: 'hydrogen',
        createdAt: new Date().toISOString(),
      },
    ],
    'Compare with this showroom rack',
    [
      {
        id: 'a2',
        filename: 'rack.png',
        mimeType: 'image/png',
        dataBase64: TINY_PNG.toString('base64'),
      },
    ]
  );

  assert.equal(contents.length, 3);
  assert.ok(contents[0].parts?.[0]?.text?.includes('oak-sample.jpg'));
  assert.equal(contents[2].parts?.length, 2);
  assert.equal(contents[2].parts?.[0]?.text, 'Compare with this showroom rack');
  assert.equal(contents[2].parts?.[1]?.inlineData?.mimeType, 'image/png');
  assert.equal(contents[2].parts?.[1]?.inlineData?.data, TINY_PNG.toString('base64'));
});

test('Slice 5 integration: Image upload, signed URL serving, multimodal chat MRP, and delete', async () => {
  await ensureTestDatabase(TEST_DB_URL);

  const setupPool = new Pool({ connectionString: TEST_DB_URL });
  await setupPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await setupPool.end();

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ridgy-uploads-test-'));

  const ctx = await buildApp({
    config: {
      databaseUrl: TEST_DB_URL,
      geminiApiKey: '',
      storageBackend: 'local',
      localStorageDir: tempDir,
    },
    autoScheduleConsolidation: false,
    autoScheduleReminders: false,
    embedder: async () => Array(768).fill(0.01),
  });

  try {
    // Register primary user
    const regRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'slice5@ridgy.test',
        password: 'supersecretpassword',
        displayName: 'Brian',
      },
    });
    assert.equal(regRes.statusCode, 201);
    const { token } = regRes.json();
    const authHeaders = { authorization: `Bearer ${token}` };

    // Register second user for isolation check
    const regRes2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'other@ridgy.test',
        password: 'supersecretpassword',
        displayName: 'Other',
      },
    });
    assert.equal(regRes2.statusCode, 201);
    const otherToken = regRes2.json().token;

    // 1. Upload PNG image via multipart
    const boundary = '----RidgyImgBoundary';
    const partHead = Buffer.from(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="showroom-display.png"',
        'Content-Type: image/png',
        '',
        '',
      ].join('\r\n')
    );
    const partTail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const multipart = Buffer.concat([partHead, TINY_PNG, partTail]);

    const uploadRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/attachments/upload',
      headers: {
        ...authHeaders,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipart,
    });
    assert.equal(uploadRes.statusCode, 201);
    const att = uploadRes.json().attachment;
    assert.equal(att.filename, 'showroom-display.png');
    assert.equal(att.mimeType, 'image/png');
    assert.equal(att.sizeBytes, TINY_PNG.length);
    assert.ok(att.url.startsWith(`/api/attachments/${att.id}/content?exp=`));

    // 2. Fetch via signed URL (no auth header needed, as <img src> does)
    const signedRes = await ctx.app.inject({
      method: 'GET',
      url: att.url,
    });
    assert.equal(signedRes.statusCode, 200);
    assert.equal(signedRes.headers['content-type'], 'image/png');
    assert.deepEqual(signedRes.rawPayload, TINY_PNG);

    // 3. Unsigned request without auth returns 401
    const unauthRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/attachments/${att.id}/content`,
    });
    assert.equal(unauthRes.statusCode, 401);

    // 4. Other user with Bearer token gets 404
    const otherRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/attachments/${att.id}/content`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    assert.equal(otherRes.statusCode, 404);

    // 5. Create thread and send image-only message (empty text + attachmentIds)
    const threadRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: authHeaders,
      payload: { domain: 'work' },
    });
    assert.equal(threadRes.statusCode, 201);
    const threadId = threadRes.json().thread.id;

    const msgRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: authHeaders,
      payload: {
        text: '',
        modelTier: 'hydrogen',
        attachmentIds: [att.id],
      },
    });
    assert.equal(msgRes.statusCode, 200);
    assert.ok(msgRes.body.includes('showroom-display.png'));
    assert.ok(msgRes.body.includes('event: mrp_completed'));

    // 6. Verify MRP stored attachments with refreshed signed URLs
    const mrpsRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/mrps`,
      headers: authHeaders,
    });
    assert.equal(mrpsRes.statusCode, 200);
    const mrps = mrpsRes.json().mrps;
    assert.equal(mrps.length, 1);
    assert.equal(mrps[0].attachments.length, 1);
    assert.equal(mrps[0].attachments[0].filename, 'showroom-display.png');
    assert.ok(mrps[0].attachments[0].url.includes('sig='));

    // 7. Verify Settings reports storage backend
    const settingsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: authHeaders,
    });
    assert.equal(settingsRes.statusCode, 200);
    assert.equal(settingsRes.json().storage.backend, 'local');

    // 8. Delete attachment and confirm it is gone
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/attachments/${att.id}`,
      headers: authHeaders,
    });
    assert.equal(delRes.statusCode, 204);

    const afterDelRes = await ctx.app.inject({
      method: 'GET',
      url: att.url,
    });
    assert.equal(afterDelRes.statusCode, 404);
  } finally {
    await ctx.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
