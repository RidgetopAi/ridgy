import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { executeAgentTool } from '../src/agent/tools.js';
import { parseMasterAccountListText } from '../src/modules/planner/account-parser.js';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/ridgy_planner_test';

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

const SAMPLE_MASTER_ACCOUNT_TEXT = `Master Account List
Rep: C01 78 BRIAN JONES HS · Total Accounts: 7 · Total Credit Line: $187,500
Account Account Name / T/A Address City, ST Zip Phone Contact Credit Line
1UNI690SHA 1 UNITED CONTRACTING INC
T/A FLOOR CVG INTL
6905 ROANOKE ROAD SHAWSVILLE, VA
24162
(540) 268-0077 JAMES SPENCE $0
CENT560LYN CENTRAL VA FLOORING 7621 TIMBERLAKE ROAD LYNCHBURG, VA
24502
(434) 439-4140 WHITNEY $60,000
FLOO880LYN THE FLOOR SHOW INC
DBA CARPET ONE FLOOR&HOME
20695 TIMBERLAKE ROAD LYNCHBURG, VA
24502
(434) 237-6233 CRYSTAL $20,000
HOUS231SOU THE HOUSE OF CARPETS INC 231 MAIN STREET SOUTH BOSTON, VA
24592
(434) 575-7900 DEL BANE $7,500
NEAT427LEW S.J. NEATHAWK LBR CO INC PO DRAWER 427 LEWISBURG, WV
24901
(304) 645-1351 MELISSA $40,000
SHER400LYN SHERWIN WILLIAMS #5475 4004 MURRAY PL STE B LYNCHBURG, VA
24501-5004
(434) 528-3016 — $10,000
Master Account List — C01 78 BRIAN JONES HS Page 2 of 2
Account Account Name / T/A Address City, ST Zip Phone Contact Credit Line
FLOO180CHA FLOOR FASHIONS 2422 RICHMOND RD RT 250 E CHARLOTTESVILLE,
VA 22901
(434) 296-7744 JULIE GRAY $20,000
Total Across 7 Accounts $157,500`;

test('parseMasterAccountListText accurately extracts codes, DBA/T/A, addresses, 2-word cities, phones, contacts, and credit lines', () => {
  const parsed = parseMasterAccountListText(SAMPLE_MASTER_ACCOUNT_TEXT);
  assert.equal(parsed.length, 7);

  const byCode = new Map(parsed.map((a) => [a.accountCode, a]));

  const united = byCode.get('1UNI690SHA')!;
  assert.equal(united.name, '1 UNITED CONTRACTING INC');
  assert.equal(united.dbaName, 'FLOOR CVG INTL');
  assert.equal(united.address, '6905 ROANOKE ROAD');
  assert.equal(united.city, 'Shawsville');
  assert.equal(united.state, 'VA');
  assert.equal(united.zip, '24162');
  assert.equal(united.phone, '(540) 268-0077');
  assert.equal(united.contactName, 'JAMES SPENCE');
  assert.equal(united.creditLine, 0);

  const central = byCode.get('CENT560LYN')!;
  assert.equal(central.name, 'CENTRAL VA FLOORING');
  assert.equal(central.city, 'Lynchburg');
  assert.equal(central.creditLine, 60000);
  assert.equal(central.contactName, 'WHITNEY');

  const carpetOne = byCode.get('FLOO880LYN')!;
  assert.equal(carpetOne.name, 'THE FLOOR SHOW INC');
  assert.equal(carpetOne.dbaName, 'CARPET ONE FLOOR&HOME');
  assert.equal(carpetOne.city, 'Lynchburg');

  const southBoston = byCode.get('HOUS231SOU')!;
  assert.equal(southBoston.city, 'South Boston');
  assert.equal(southBoston.address, '231 MAIN STREET');

  const poDrawer = byCode.get('NEAT427LEW')!;
  assert.equal(poDrawer.address, 'PO DRAWER 427');
  assert.equal(poDrawer.city, 'Lewisburg');
  assert.equal(poDrawer.state, 'WV');

  const sherwin = byCode.get('SHER400LYN')!;
  assert.equal(sherwin.contactName, null);
  assert.equal(sherwin.zip, '24501-5004');
  assert.equal(sherwin.city, 'Lynchburg');

  const rt250 = byCode.get('FLOO180CHA')!;
  assert.equal(rt250.city, 'Charlottesville');
  assert.equal(rt250.address, '2422 RICHMOND RD RT 250 E');
});

test('Planner integration: sync from Docs, CRUD, drag-and-drop swap, lastVisitedAt, agent tools, and Pop-in Contact Prior reminders', async () => {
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
    embedder: async (texts) => texts.map(() => Array(768).fill(0.02)),
  });

  try {
    const reg = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'planner@ridgy.test',
        password: 'supersecretpassword',
        displayName: 'Brian',
      },
    });
    assert.equal(reg.statusCode, 201);
    const { token, user } = reg.json();
    const authHeaders = { authorization: `Bearer ${token}` };

    // 1. Insert Master_Account_List document into Docs
    await ctx.pool.query(
      `INSERT INTO documents (user_id, filename, title, mime_type, size_bytes, domain, content_text, char_count, chunk_count)
       VALUES ($1, 'Master_Account_List.pdf', 'Master_Account_List', 'application/pdf', 1200, 'work', $2, $3, 1)`,
      [user.id, SAMPLE_MASTER_ACCOUNT_TEXT, SAMPLE_MASTER_ACCOUNT_TEXT.length]
    );

    // 2. Sync accounts from Docs
    const syncRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/planner/accounts/sync',
      headers: authHeaders,
      payload: {},
    });
    assert.equal(syncRes.statusCode, 200);
    const synced = syncRes.json();
    assert.equal(synced.parsedCount, 7);
    assert.equal(synced.upsertedCount, 7);
    assert.equal(synced.accounts.length, 7);

    // 3. Filter accounts by city = Lynchburg
    const lynchRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/planner/accounts?city=Lynchburg&sort=credit',
      headers: authHeaders,
    });
    assert.equal(lynchRes.statusCode, 200);
    const lynchAccounts = lynchRes.json().accounts;
    assert.equal(lynchAccounts.length, 3);
    assert.equal(lynchAccounts[0].accountCode, 'CENT560LYN');

    // 4. Upsert Pop-in #1 and Scheduled Meeting #1 on 2026-12-22
    const popInRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/planner/blocks',
      headers: authHeaders,
      payload: {
        planDate: '2026-12-22',
        slotKey: 'pop_in_1',
        accountId: lynchAccounts[0].id,
        purpose: 'Thank Whitney for order, ask for sundries',
      },
    });
    assert.equal(popInRes.statusCode, 200);
    const popInBlock = popInRes.json().block;
    assert.equal(popInBlock.title, 'CENTRAL VA FLOORING');
    assert.equal(popInBlock.contactedPrior, false);

    const meetingRes = await ctx.app.inject({
      method: 'PUT',
      url: '/api/planner/blocks',
      headers: authHeaders,
      payload: {
        planDate: '2026-12-22',
        slotKey: 'meeting_1',
        accountId: lynchAccounts[1].id,
        purpose: 'PK training & LVP display review',
        customStartTime: '10:30',
      },
    });
    assert.equal(meetingRes.statusCode, 200);
    const meetingBlock = meetingRes.json().block;
    assert.equal(meetingBlock.customStartTime, '10:30');

    // 5. Drag-and-drop swap: move Pop-in #1 onto Meeting #1
    const swapRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/planner/blocks/${popInBlock.id}/move`,
      headers: authHeaders,
      payload: { planDate: '2026-12-22', slotKey: 'meeting_1' },
    });
    assert.equal(swapRes.statusCode, 200);
    assert.equal(swapRes.json().block.slotKey, 'meeting_1');

    const weekRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/planner/blocks?start=2026-12-21&end=2026-12-25',
      headers: authHeaders,
    });
    assert.equal(weekRes.statusCode, 200);
    const blocks = weekRes.json().blocks;
    assert.equal(blocks.length, 2);
    const swappedPopIn = blocks.find((b: { slotKey: string }) => b.slotKey === 'pop_in_1');
    assert.equal(swappedPopIn.id, meetingBlock.id);

    // 6. Complete a block -> updates account lastVisitedAt
    const completeRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/planner/blocks/${popInBlock.id}`,
      headers: authHeaders,
      payload: { completed: true, outcomeNotes: 'Booked Q1 promo commitment' },
    });
    assert.equal(completeRes.statusCode, 200);
    assert.equal(completeRes.json().block.completed, true);

    const accAfterVisit = await ctx.plannerService.getAccount(user.id, lynchAccounts[0].id);
    assert.ok(accAfterVisit?.lastVisitedAt, 'Completing block should stamp account.lastVisitedAt');

    // 7. Native Agent Tools: schedule via fuzzy account_query + read back + clear
    const toolCtx = {
      userId: user.id,
      memoryConversationId: 'conv-test',
      modelTier: 'hydrogen' as const,
      gmailSendEnabled: false,
      mandrelEnabled: false,
      mandrelDefaultProject: null,
      defaultTimezone: 'America/New_York',
      onReportCreated: () => {},
      escalateToNeon: async () => '',
      webSearch: async () => ({ query: '', summary: '', sources: [] }),
    };
    const toolServices = {
      memoryService: ctx.memoryService,
      todosService: ctx.todosService,
      calendarService: ctx.calendarService,
      gmailService: ctx.gmailService,
      docsService: ctx.docsService,
      mandrelService: ctx.mandrelService,
      plannerService: ctx.plannerService,
    };

    const setToolRes = await executeAgentTool(
      'planner_set_block',
      {
        plan_date: '2026-12-24',
        slot_key: 'meeting_2',
        account_query: 'Carpet One',
        purpose: 'Follow-up from pop-in: review new sample boards',
      },
      toolServices,
      toolCtx
    );
    assert.equal(setToolRes.ok, true);
    const createdByTool = setToolRes.block as { accountId: string; title: string };
    assert.equal(createdByTool.accountId, lynchAccounts[1].id);
    assert.equal(createdByTool.title, 'CARPET ONE FLOOR&HOME');

    const schedToolRes = await executeAgentTool(
      'planner_get_schedule',
      { start_date: '2026-12-21', end_date: '2026-12-25' },
      toolServices,
      toolCtx
    );
    assert.equal(schedToolRes.ok, true);
    assert.equal(schedToolRes.count, 3);

    // 8. Pop-in Contact Prior reminder idempotency
    // Schedule an uncontacted pop-in for tomorrow relative to a controlled `now` (2026-12-21 16:00 EST = 21:00 UTC)
    const testNow = new Date('2026-12-21T21:00:00Z'); // 4:00 PM EST on Dec 21 -> tomorrow is Dec 22!
    // Ensure CURRENT_DATE window matches by temporarily testing with a tomorrow-from-real-today pop-in
    const realToday = new Date();
    const tomorrowUtc = new Date(
      Date.UTC(realToday.getUTCFullYear(), realToday.getUTCMonth(), realToday.getUTCDate() + 1)
    );
    const tomorrowYmd = tomorrowUtc.toISOString().slice(0, 10);
    await ctx.plannerService.upsertBlock(user.id, {
      planDate: tomorrowYmd,
      slotKey: 'pop_in_2',
      accountId: lynchAccounts[0].id,
      contactedPrior: false,
    });
    // Simulate 4:00 PM Eastern on realToday (21:00 UTC)
    const today4pmEst = new Date(
      Date.UTC(realToday.getUTCFullYear(), realToday.getUTCMonth(), realToday.getUTCDate(), 21, 0, 0)
    );
    void testNow;
    const firstPass = await ctx.plannerService.processPopInContactReminders(today4pmEst);
    assert.ok(firstPass >= 1, 'Should fire Contact Prior reminder for tomorrow uncontacted pop-in');
    const secondPass = await ctx.plannerService.processPopInContactReminders(today4pmEst);
    assert.equal(secondPass, 0, 'Reminder should be idempotent and not refire');
  } finally {
    await ctx.close();
  }
});
