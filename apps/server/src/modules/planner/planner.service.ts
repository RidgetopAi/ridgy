import type { Pool } from 'pg';
import {
  PLANNER_SLOTS,
  type AccountItem,
  type CreateAccountRequest,
  type PlannerBlockItem,
  type PlannerSlotDefinition,
  type PlannerSlotKey,
  type SyncAccountsResponse,
  type UpdatePlannerBlockRequest,
  type UpsertPlannerBlockRequest,
} from '@ridgy/shared';
import type { CalendarService } from '../google/calendar.service.js';
import type { PushService } from '../todos/push.service.js';
import type { SettingsService } from '../settings/settings.service.js';
import { parseMasterAccountListText } from './account-parser.js';

export class PlannerNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlannerNotFoundError';
  }
}

export class PlannerValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlannerValidationError';
  }
}

interface AccountRow {
  id: string;
  user_id: string;
  account_code: string;
  name: string;
  dba_name: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  contact_name: string | null;
  credit_line: number | null;
  notes: string | null;
  source_document_id: string | null;
  last_visited_at: Date | null;
  last_scheduled_date?: Date | string | null;
  created_at: Date;
  updated_at: Date;
}

interface BlockJoinRow {
  id: string;
  user_id: string;
  plan_date: Date | string;
  slot_key: PlannerSlotKey;
  account_id: string | null;
  title: string;
  custom_start_time: string | null;
  custom_end_time: string | null;
  purpose: string | null;
  outcome_notes: string | null;
  contacted_prior: boolean;
  completed: boolean;
  completed_at: Date | null;
  google_event_id: string | null;
  google_event_link: string | null;
  google_account_email: string | null;
  created_at: Date;
  updated_at: Date;
  acc_id: string | null;
  acc_code: string | null;
  acc_name: string | null;
  acc_dba_name: string | null;
  acc_address: string | null;
  acc_city: string | null;
  acc_state: string | null;
  acc_zip: string | null;
  acc_phone: string | null;
  acc_contact_name: string | null;
  acc_credit_line: number | null;
}

const SLOT_MAP = new Map<PlannerSlotKey, PlannerSlotDefinition>(
  PLANNER_SLOTS.map((s) => [s.key, s])
);

function formatDateOnly(val: Date | string): string {
  if (typeof val === 'string') return val.slice(0, 10);
  const y = val.getUTCFullYear();
  const m = String(val.getUTCMonth() + 1).padStart(2, '0');
  const d = String(val.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function assertIsoDate(val: string, field = 'planDate'): string {
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new PlannerValidationError(`${field} must be YYYY-MM-DD`);
  }
  return trimmed;
}

function toAccountItem(row: AccountRow): AccountItem {
  return {
    id: row.id,
    userId: row.user_id,
    accountCode: row.account_code,
    name: row.name,
    dbaName: row.dba_name,
    address: row.address,
    city: row.city,
    state: row.state,
    zip: row.zip,
    phone: row.phone,
    contactName: row.contact_name,
    creditLine: row.credit_line,
    notes: row.notes,
    sourceDocumentId: row.source_document_id,
    lastVisitedAt: row.last_visited_at ? row.last_visited_at.toISOString() : null,
    lastScheduledDate: row.last_scheduled_date ? formatDateOnly(row.last_scheduled_date) : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toBlockItem(row: BlockJoinRow): PlannerBlockItem {
  return {
    id: row.id,
    userId: row.user_id,
    planDate: formatDateOnly(row.plan_date),
    slotKey: row.slot_key,
    accountId: row.account_id,
    title: row.title,
    customStartTime: row.custom_start_time,
    customEndTime: row.custom_end_time,
    purpose: row.purpose,
    outcomeNotes: row.outcome_notes,
    contactedPrior: row.contacted_prior,
    completed: row.completed,
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    googleEventId: row.google_event_id,
    googleEventLink: row.google_event_link,
    googleAccountEmail: row.google_account_email,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    account: row.acc_id
      ? {
          id: row.acc_id,
          accountCode: row.acc_code!,
          name: row.acc_name!,
          dbaName: row.acc_dba_name,
          address: row.acc_address,
          city: row.acc_city,
          state: row.acc_state,
          zip: row.acc_zip,
          phone: row.acc_phone,
          contactName: row.acc_contact_name,
          creditLine: row.acc_credit_line,
        }
      : null,
  };
}

/**
 * Normalizes a flexible time string ("10:00", "2:30 PM", "14:30") into "HH:MM" (24h).
 * Falls back to `fallbackHHMM` if unparseable.
 */
function normalizeTimeHHMM(raw: string | null | undefined, fallbackHHMM: string): string {
  if (!raw || !raw.trim()) return fallbackHHMM;
  const s = raw.trim().toUpperCase();
  const m12 = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/);
  if (m12) {
    let h = Number.parseInt(m12[1], 10);
    const min = Number.parseInt(m12[2] ?? '0', 10);
    if (m12[3] === 'PM' && h < 12) h += 12;
    if (m12[3] === 'AM' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  }
  const m24 = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h = Number.parseInt(m24[1], 10);
    const min = Number.parseInt(m24[2], 10);
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
  }
  return fallbackHHMM;
}

/**
 * Formats a wall-clock YYYY-MM-DD + HH:MM in an IANA timezone into an RFC3339 datetime
 * with explicit offset (e.g. `2026-12-22T10:00:00-05:00`) for Google Calendar API.
 */
function buildZonedIsoDateTime(dateYmd: string, hhmm: string, timeZone: string): string {
  const [y, m, d] = dateYmd.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const approxUtc = new Date(Date.UTC(y, m - 1, d, hh, mm, 0));

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(approxUtc);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
    const offsetMatch = tzPart.match(/GMT([+-]\d{2}:\d{2})/);
    if (offsetMatch) {
      return `${dateYmd}T${hhmm}:00${offsetMatch[1]}`;
    }
  } catch {
    // fallback to UTC below
  }
  return `${dateYmd}T${hhmm}:00Z`;
}

function getLocalDateAndHour(now: Date, timeZone: string): { dateYmd: string; hour: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
    return {
      dateYmd: `${get('year')}-${get('month')}-${get('day')}`,
      hour: Number.parseInt(get('hour'), 10) % 24,
    };
  } catch {
    return {
      dateYmd: formatDateOnly(now),
      hour: now.getUTCHours(),
    };
  }
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return formatDateOnly(dt);
}

const BLOCK_SELECT_SQL = `
  SELECT
    b.*,
    a.id AS acc_id,
    a.account_code AS acc_code,
    a.name AS acc_name,
    a.dba_name AS acc_dba_name,
    a.address AS acc_address,
    a.city AS acc_city,
    a.state AS acc_state,
    a.zip AS acc_zip,
    a.phone AS acc_phone,
    a.contact_name AS acc_contact_name,
    a.credit_line AS acc_credit_line
  FROM planner_blocks b
  LEFT JOIN accounts a ON a.id = b.account_id
`;

export class PlannerService {
  private reminderTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly calendarService: CalendarService,
    private readonly pushService: PushService,
    private readonly settingsService: SettingsService
  ) {}

  // ── Accounts ─────────────────────────────────────────────────────────────

  async listAccounts(
    userId: string,
    opts: { search?: string; city?: string; sort?: 'name' | 'credit' | 'least_visited'; limit?: number } = {}
  ): Promise<AccountItem[]> {
    const params: unknown[] = [userId];
    const clauses: string[] = ['a.user_id = $1'];

    if (opts.city && opts.city.trim()) {
      params.push(opts.city.trim());
      clauses.push(`LOWER(a.city) = LOWER($${params.length})`);
    }
    if (opts.search && opts.search.trim()) {
      params.push(`%${opts.search.trim()}%`);
      const p = `$${params.length}`;
      clauses.push(
        `(a.name ILIKE ${p} OR COALESCE(a.dba_name, '') ILIKE ${p} OR a.account_code ILIKE ${p} OR COALESCE(a.city, '') ILIKE ${p} OR COALESCE(a.contact_name, '') ILIKE ${p})`
      );
    }

    const orderBy =
      opts.sort === 'credit'
        ? 'COALESCE(a.credit_line, 0) DESC, a.name ASC'
        : opts.sort === 'least_visited'
          ? 'a.last_visited_at ASC NULLS FIRST, last_scheduled_date ASC NULLS FIRST, COALESCE(a.credit_line, 0) DESC'
          : 'a.name ASC';

    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    params.push(limit);

    const res = await this.pool.query<AccountRow>(
      `SELECT
         a.*,
         (
           SELECT MAX(pb.plan_date)
           FROM planner_blocks pb
           WHERE pb.user_id = a.user_id AND pb.account_id = a.id
         ) AS last_scheduled_date
       FROM accounts a
       WHERE ${clauses.join(' AND ')}
       ORDER BY ${orderBy}
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(toAccountItem);
  }

  async getAccount(userId: string, accountId: string): Promise<AccountItem | null> {
    const res = await this.pool.query<AccountRow>(
      `SELECT
         a.*,
         (
           SELECT MAX(pb.plan_date)
           FROM planner_blocks pb
           WHERE pb.user_id = a.user_id AND pb.account_id = a.id
         ) AS last_scheduled_date
       FROM accounts a
       WHERE a.id = $1 AND a.user_id = $2`,
      [accountId, userId]
    );
    return res.rows[0] ? toAccountItem(res.rows[0]) : null;
  }

  async findAccountByQuery(userId: string, query: string): Promise<AccountItem | null> {
    const q = query.trim();
    if (!q) return null;

    // 1. Exact account code match
    const exact = await this.pool.query<AccountRow>(
      `SELECT a.* FROM accounts a WHERE a.user_id = $1 AND LOWER(a.account_code) = LOWER($2) LIMIT 1`,
      [userId, q]
    );
    if (exact.rows[0]) return toAccountItem(exact.rows[0]);

    // 2. ILIKE match on name, dba_name, or code
    const fuzzy = await this.pool.query<AccountRow>(
      `SELECT a.* FROM accounts a
       WHERE a.user_id = $1
         AND (
           a.name ILIKE $2
           OR COALESCE(a.dba_name, '') ILIKE $2
           OR a.account_code ILIKE $2
           OR (a.name || ' ' || COALESCE(a.dba_name, '') || ' ' || COALESCE(a.city, '')) ILIKE $2
         )
       ORDER BY COALESCE(a.credit_line, 0) DESC, a.name ASC
       LIMIT 1`,
      [userId, `%${q}%`]
    );
    if (fuzzy.rows[0]) return toAccountItem(fuzzy.rows[0]);

    // 3. Token-level fallback (e.g., "Central VA Lynchburg")
    const tokens = q
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/gi, ''))
      .filter((t) => t.length >= 2);
    if (tokens.length > 1) {
      const params: unknown[] = [userId];
      const tokenClauses = tokens.map((tok) => {
        params.push(`%${tok}%`);
        const p = `$${params.length}`;
        return `(a.name || ' ' || COALESCE(a.dba_name, '') || ' ' || COALESCE(a.city, '') || ' ' || COALESCE(a.contact_name, '')) ILIKE ${p}`;
      });
      const multi = await this.pool.query<AccountRow>(
        `SELECT a.* FROM accounts a
         WHERE a.user_id = $1 AND ${tokenClauses.join(' AND ')}
         ORDER BY COALESCE(a.credit_line, 0) DESC, a.name ASC
         LIMIT 1`,
        params
      );
      if (multi.rows[0]) return toAccountItem(multi.rows[0]);
    }

    return null;
  }

  async createAccount(userId: string, input: CreateAccountRequest): Promise<AccountItem> {
    const name = input.name.trim();
    if (!name) throw new PlannerValidationError('Account name is required');
    const code =
      input.accountCode?.trim().toUpperCase() ||
      `CUST${Date.now().toString(36).toUpperCase().slice(-6)}`;

    const res = await this.pool.query<AccountRow>(
      `INSERT INTO accounts (
         user_id, account_code, name, dba_name, address, city, state, zip,
         phone, contact_name, credit_line, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (user_id, account_code) DO UPDATE SET
         name = EXCLUDED.name,
         dba_name = EXCLUDED.dba_name,
         address = EXCLUDED.address,
         city = EXCLUDED.city,
         state = EXCLUDED.state,
         zip = EXCLUDED.zip,
         phone = EXCLUDED.phone,
         contact_name = EXCLUDED.contact_name,
         credit_line = EXCLUDED.credit_line,
         notes = EXCLUDED.notes,
         updated_at = NOW()
       RETURNING *`,
      [
        userId,
        code,
        name,
        input.dbaName?.trim() || null,
        input.address?.trim() || null,
        input.city?.trim() || null,
        input.state?.trim().toUpperCase() || null,
        input.zip?.trim() || null,
        input.phone?.trim() || null,
        input.contactName?.trim() || null,
        input.creditLine ?? null,
        input.notes?.trim() || null,
      ]
    );
    return toAccountItem(res.rows[0]);
  }

  async deleteAccount(userId: string, accountId: string): Promise<void> {
    const res = await this.pool.query('DELETE FROM accounts WHERE id = $1 AND user_id = $2', [
      accountId,
      userId,
    ]);
    if ((res.rowCount ?? 0) === 0) {
      throw new PlannerNotFoundError('Account not found');
    }
  }

  async syncAccountsFromDocument(
    userId: string,
    documentId?: string
  ): Promise<SyncAccountsResponse> {
    let docRow: { id: string; title: string; content_text: string } | undefined;

    if (documentId) {
      const res = await this.pool.query<{ id: string; title: string; content_text: string }>(
        'SELECT id, title, content_text FROM documents WHERE id = $1 AND user_id = $2',
        [documentId, userId]
      );
      docRow = res.rows[0];
    } else {
      const res = await this.pool.query<{ id: string; title: string; content_text: string }>(
        `SELECT id, title, content_text
         FROM documents
         WHERE user_id = $1
           AND (
             title ILIKE '%account%'
             OR filename ILIKE '%account%'
             OR content_text ILIKE '%Master Account List%'
           )
         ORDER BY updated_at DESC, created_at DESC
         LIMIT 1`,
        [userId]
      );
      docRow = res.rows[0];
    }

    if (!docRow) {
      throw new PlannerNotFoundError(
        'No Master Account List document found in Docs. Upload Master_Account_List.pdf first.'
      );
    }

    const parsed = parseMasterAccountListText(docRow.content_text);
    if (parsed.length === 0) {
      throw new PlannerValidationError(
        `Could not parse any accounts from "${docRow.title}". Check the document format.`
      );
    }

    let upsertedCount = 0;
    for (const acc of parsed) {
      await this.pool.query(
        `INSERT INTO accounts (
           user_id, account_code, name, dba_name, address, city, state, zip,
           phone, contact_name, credit_line, source_document_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (user_id, account_code) DO UPDATE SET
           name = EXCLUDED.name,
           dba_name = EXCLUDED.dba_name,
           address = EXCLUDED.address,
           city = EXCLUDED.city,
           state = EXCLUDED.state,
           zip = EXCLUDED.zip,
           phone = EXCLUDED.phone,
           contact_name = EXCLUDED.contact_name,
           credit_line = EXCLUDED.credit_line,
           source_document_id = EXCLUDED.source_document_id,
           updated_at = NOW()`,
        [
          userId,
          acc.accountCode,
          acc.name,
          acc.dbaName,
          acc.address,
          acc.city,
          acc.state,
          acc.zip,
          acc.phone,
          acc.contactName,
          acc.creditLine,
          docRow.id,
        ]
      );
      upsertedCount++;
    }

    const accounts = await this.listAccounts(userId);
    return {
      documentId: docRow.id,
      documentTitle: docRow.title,
      parsedCount: parsed.length,
      upsertedCount,
      accounts,
    };
  }

  // ── Planner Blocks ───────────────────────────────────────────────────────

  async listBlocks(
    userId: string,
    opts: { startDate: string; endDate: string }
  ): Promise<PlannerBlockItem[]> {
    const start = assertIsoDate(opts.startDate, 'startDate');
    const end = assertIsoDate(opts.endDate, 'endDate');

    const res = await this.pool.query<BlockJoinRow>(
      `${BLOCK_SELECT_SQL}
       WHERE b.user_id = $1
         AND b.plan_date >= $2::date
         AND b.plan_date <= $3::date
       ORDER BY b.plan_date ASC, b.slot_key ASC`,
      [userId, start, end]
    );
    return res.rows.map(toBlockItem);
  }

  async getBlock(userId: string, blockId: string): Promise<PlannerBlockItem> {
    const res = await this.pool.query<BlockJoinRow>(
      `${BLOCK_SELECT_SQL} WHERE b.id = $1 AND b.user_id = $2`,
      [blockId, userId]
    );
    if (!res.rows[0]) throw new PlannerNotFoundError('Planner block not found');
    return toBlockItem(res.rows[0]);
  }

  async upsertBlock(userId: string, input: UpsertPlannerBlockRequest): Promise<PlannerBlockItem> {
    const planDate = assertIsoDate(input.planDate, 'planDate');
    const slotDef = SLOT_MAP.get(input.slotKey);
    if (!slotDef) throw new PlannerValidationError(`Invalid slotKey: ${input.slotKey}`);

    let account: AccountItem | null = null;
    if (input.accountId) {
      account = await this.getAccount(userId, input.accountId);
      if (!account) throw new PlannerNotFoundError('Referenced account not found');
    }

    const existingRes = await this.pool.query<{ id: string }>(
      `SELECT id FROM planner_blocks WHERE user_id = $1 AND plan_date = $2::date AND slot_key = $3`,
      [userId, planDate, input.slotKey]
    );

    if (existingRes.rows[0]) {
      return this.updateBlock(userId, existingRes.rows[0].id, {
        accountId: input.accountId,
        title:
          input.title?.trim() ||
          (account ? account.dbaName || account.name : undefined),
        customStartTime: input.customStartTime,
        customEndTime: input.customEndTime,
        purpose: input.purpose,
        outcomeNotes: input.outcomeNotes,
        contactedPrior: input.contactedPrior,
        completed: input.completed,
        syncToCalendar: input.syncToCalendar,
      });
    }

    const title =
      input.title?.trim() ||
      (account ? account.dbaName || account.name : slotDef.shortLabel);
    const completed = Boolean(input.completed);

    const res = await this.pool.query<{ id: string }>(
      `INSERT INTO planner_blocks (
         user_id, plan_date, slot_key, account_id, title,
         custom_start_time, custom_end_time, purpose, outcome_notes,
         contacted_prior, completed, completed_at
       ) VALUES ($1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id`,
      [
        userId,
        planDate,
        input.slotKey,
        account?.id ?? null,
        title,
        input.customStartTime?.trim() || null,
        input.customEndTime?.trim() || null,
        input.purpose?.trim() || null,
        input.outcomeNotes?.trim() || null,
        Boolean(input.contactedPrior),
        completed,
        completed ? new Date() : null,
      ]
    );

    const blockId = res.rows[0].id;
    if (completed && account) {
      await this.pool.query(
        'UPDATE accounts SET last_visited_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2',
        [account.id, userId]
      );
    }

    if (input.syncToCalendar) {
      try {
        return await this.syncBlockToCalendar(userId, blockId);
      } catch (err) {
        console.warn('[planner] Calendar sync failed during upsert:', err);
      }
    }

    return this.getBlock(userId, blockId);
  }

  async updateBlock(
    userId: string,
    blockId: string,
    input: UpdatePlannerBlockRequest
  ): Promise<PlannerBlockItem> {
    const existing = await this.getBlock(userId, blockId);

    let nextAccountId = existing.accountId;
    let linkedAccount: AccountItem | null = null;
    if (input.accountId !== undefined) {
      if (input.accountId === null) {
        nextAccountId = null;
      } else {
        linkedAccount = await this.getAccount(userId, input.accountId);
        if (!linkedAccount) throw new PlannerNotFoundError('Referenced account not found');
        nextAccountId = linkedAccount.id;
      }
    }

    const nextTitle =
      input.title !== undefined
        ? input.title.trim() || existing.title
        : linkedAccount
          ? linkedAccount.dbaName || linkedAccount.name
          : existing.title;
    const nextCustomStart =
      input.customStartTime !== undefined
        ? input.customStartTime?.trim() || null
        : existing.customStartTime;
    const nextCustomEnd =
      input.customEndTime !== undefined
        ? input.customEndTime?.trim() || null
        : existing.customEndTime;
    const nextPurpose =
      input.purpose !== undefined ? input.purpose?.trim() || null : existing.purpose;
    const nextOutcome =
      input.outcomeNotes !== undefined
        ? input.outcomeNotes?.trim() || null
        : existing.outcomeNotes;
    const nextContacted =
      input.contactedPrior !== undefined ? input.contactedPrior : existing.contactedPrior;
    const nextCompleted = input.completed !== undefined ? input.completed : existing.completed;
    const nextCompletedAt =
      nextCompleted && !existing.completed
        ? new Date()
        : nextCompleted
          ? existing.completedAt
            ? new Date(existing.completedAt)
            : new Date()
          : null;

    await this.pool.query(
      `UPDATE planner_blocks
       SET account_id = $1,
           title = $2,
           custom_start_time = $3,
           custom_end_time = $4,
           purpose = $5,
           outcome_notes = $6,
           contacted_prior = $7,
           completed = $8,
           completed_at = $9,
           updated_at = NOW()
       WHERE id = $10 AND user_id = $11`,
      [
        nextAccountId,
        nextTitle,
        nextCustomStart,
        nextCustomEnd,
        nextPurpose,
        nextOutcome,
        nextContacted,
        nextCompleted,
        nextCompletedAt,
        blockId,
        userId,
      ]
    );

    if (nextCompleted && !existing.completed && nextAccountId) {
      await this.pool.query(
        'UPDATE accounts SET last_visited_at = NOW(), updated_at = NOW() WHERE id = $1 AND user_id = $2',
        [nextAccountId, userId]
      );
    }

    if (input.syncToCalendar || (existing.googleEventId && (input.title || input.purpose || input.customStartTime || input.customEndTime))) {
      try {
        return await this.syncBlockToCalendar(userId, blockId);
      } catch (err) {
        console.warn('[planner] Calendar sync failed during update:', err);
      }
    }

    return this.getBlock(userId, blockId);
  }

  async moveBlock(
    userId: string,
    blockId: string,
    targetPlanDate: string,
    targetSlotKey: PlannerSlotKey
  ): Promise<PlannerBlockItem> {
    const destDate = assertIsoDate(targetPlanDate, 'planDate');
    if (!SLOT_MAP.has(targetSlotKey)) {
      throw new PlannerValidationError(`Invalid slotKey: ${targetSlotKey}`);
    }

    const source = await this.getBlock(userId, blockId);
    if (source.planDate === destDate && source.slotKey === targetSlotKey) {
      return source;
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const destRes = await client.query<{ id: string }>(
        `SELECT id FROM planner_blocks WHERE user_id = $1 AND plan_date = $2::date AND slot_key = $3`,
        [userId, destDate, targetSlotKey]
      );
      const destId = destRes.rows[0]?.id;

      if (destId) {
        // Swap cleanly using a temporary far-future date to satisfy unique constraint
        await client.query(
          `UPDATE planner_blocks SET plan_date = '1970-01-01'::date WHERE id = $1`,
          [destId]
        );
        await client.query(
          `UPDATE planner_blocks
           SET plan_date = $1::date, slot_key = $2, contact_reminded_at = NULL, updated_at = NOW()
           WHERE id = $3`,
          [destDate, targetSlotKey, blockId]
        );
        await client.query(
          `UPDATE planner_blocks
           SET plan_date = $1::date, slot_key = $2, contact_reminded_at = NULL, updated_at = NOW()
           WHERE id = $3`,
          [source.planDate, source.slotKey, destId]
        );
      } else {
        await client.query(
          `UPDATE planner_blocks
           SET plan_date = $1::date, slot_key = $2, contact_reminded_at = NULL, updated_at = NOW()
           WHERE id = $3 AND user_id = $4`,
          [destDate, targetSlotKey, blockId, userId]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const moved = await this.getBlock(userId, blockId);
    if (moved.googleEventId) {
      try {
        return await this.syncBlockToCalendar(userId, blockId);
      } catch (err) {
        console.warn('[planner] Calendar sync failed after move:', err);
      }
    }
    return moved;
  }

  async deleteBlock(userId: string, blockId: string): Promise<void> {
    const res = await this.pool.query(
      'DELETE FROM planner_blocks WHERE id = $1 AND user_id = $2',
      [blockId, userId]
    );
    if ((res.rowCount ?? 0) === 0) {
      throw new PlannerNotFoundError('Planner block not found');
    }
  }

  async clearSlot(userId: string, planDate: string, slotKey: PlannerSlotKey): Promise<boolean> {
    const ymd = assertIsoDate(planDate, 'planDate');
    const res = await this.pool.query(
      'DELETE FROM planner_blocks WHERE user_id = $1 AND plan_date = $2::date AND slot_key = $3',
      [userId, ymd, slotKey]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async syncBlockToCalendar(userId: string, blockId: string): Promise<PlannerBlockItem> {
    const block = await this.getBlock(userId, blockId);
    const slotDef = SLOT_MAP.get(block.slotKey)!;
    const settings = await this.settingsService.getSettings(userId);
    const timeZone = settings.defaultTimezone || 'America/New_York';

    const startHHMM = normalizeTimeHHMM(block.customStartTime, slotDef.defaultStartTime);
    const endHHMM = normalizeTimeHHMM(block.customEndTime, slotDef.defaultEndTime);
    const startIso = buildZonedIsoDateTime(block.planDate, startHHMM, timeZone);
    const endIso = buildZonedIsoDateTime(block.planDate, endHHMM, timeZone);

    const prefix =
      slotDef.kind === 'meeting'
        ? 'Scheduled Meeting'
        : slotDef.kind === 'pop_in'
          ? 'Pop-in'
          : slotDef.shortLabel;
    const summary = `${prefix}: ${block.title}`;

    const locationParts = block.account
      ? [
          block.account.address,
          [block.account.city, block.account.state].filter(Boolean).join(', '),
          block.account.zip,
        ].filter(Boolean)
      : [];
    const location = locationParts.length > 0 ? locationParts.join(', ') : undefined;

    const descLines: string[] = [];
    if (block.purpose) descLines.push(`Purpose:\n${block.purpose}`);
    if (block.account?.contactName || block.account?.phone) {
      descLines.push(
        `Contact: ${[block.account.contactName, block.account.phone].filter(Boolean).join(' · ')}`
      );
    }
    if (block.account?.accountCode) {
      descLines.push(`Account Code: ${block.account.accountCode}`);
    }
    if (block.outcomeNotes) {
      descLines.push(`Outcome / CRM Notes:\n${block.outcomeNotes}`);
    }
    descLines.push(`Standard Playbook (${slotDef.shortLabel}): ${slotDef.standardPurpose}`);

    const event = block.googleEventId
      ? await this.calendarService.updateEvent(userId, {
          account: block.googleAccountEmail ?? undefined,
          eventId: block.googleEventId,
          summary,
          start: startIso,
          end: endIso,
          location,
          description: descLines.join('\n\n'),
          timeZone,
        })
      : await this.calendarService.createEvent(userId, {
          summary,
          start: startIso,
          end: endIso,
          location,
          description: descLines.join('\n\n'),
          timeZone,
        });

    await this.pool.query(
      `UPDATE planner_blocks
       SET google_event_id = $1,
           google_event_link = $2,
           google_account_email = $3,
           updated_at = NOW()
       WHERE id = $4 AND user_id = $5`,
      [event.id, event.htmlLink, event.accountEmail, blockId, userId]
    );

    return this.getBlock(userId, blockId);
  }

  // ── Pop-in "ALWAYS CONTACT PRIOR" Push Reminder Scheduler ────────────────

  async processPopInContactReminders(now: Date = new Date()): Promise<number> {
    const res = await this.pool.query<
      BlockJoinRow & { default_timezone: string | null }
    >(
      `SELECT
         b.*,
         a.id AS acc_id,
         a.account_code AS acc_code,
         a.name AS acc_name,
         a.dba_name AS acc_dba_name,
         a.address AS acc_address,
         a.city AS acc_city,
         a.state AS acc_state,
         a.zip AS acc_zip,
         a.phone AS acc_phone,
         a.contact_name AS acc_contact_name,
         a.credit_line AS acc_credit_line,
         us.default_timezone
       FROM planner_blocks b
       LEFT JOIN accounts a ON a.id = b.account_id
       LEFT JOIN user_settings us ON us.user_id = b.user_id
       WHERE b.slot_key IN ('pop_in_1', 'pop_in_2')
         AND b.contacted_prior = FALSE
         AND b.completed = FALSE
         AND b.contact_reminded_at IS NULL
         AND b.plan_date >= (CURRENT_DATE - INTERVAL '1 day')
         AND b.plan_date <= (CURRENT_DATE + INTERVAL '2 days')`
    );

    let sentCount = 0;

    for (const row of res.rows) {
      const tz = row.default_timezone || 'America/New_York';
      const { dateYmd: localToday, hour: localHour } = getLocalDateAndHour(now, tz);
      const localTomorrow = addDaysYmd(localToday, 1);
      const planDate = formatDateOnly(row.plan_date);

      // Remind afternoon/evening prior (>= 3 PM local) for tomorrow's pop-in,
      // OR early morning (>= 7 AM local) for today's uncontacted pop-in.
      const dueTomorrow = planDate === localTomorrow && localHour >= 15;
      const dueToday = planDate === localToday && localHour >= 7 && localHour <= 13;

      if (!dueTomorrow && !dueToday) continue;

      const slotDef = SLOT_MAP.get(row.slot_key);
      const whenLabel = dueTomorrow ? 'Tomorrow' : 'Today';
      const timeLabel = row.custom_start_time || slotDef?.timeLabel || row.slot_key;
      const contactBits = [row.acc_contact_name, row.acc_phone].filter(Boolean).join(' · ');

      // Atomically claim reminder before sending push (idempotent)
      const claimed = await this.pool.query(
        `UPDATE planner_blocks
         SET contact_reminded_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND contact_reminded_at IS NULL
         RETURNING id`,
        [row.id]
      );
      if (claimed.rowCount === 0) continue;

      try {
        await this.pushService.sendToUser(row.user_id, {
          title: `Contact Prior: ${slotDef?.shortLabel ?? 'Pop-in'} ${whenLabel}`,
          body: `${row.title} (${timeLabel})${contactBits ? ` — ${contactBits}` : ''}`,
          url: '/?view=planner',
          tag: `ridgy-popin-${row.id}`,
        });
        sentCount++;
      } catch (err) {
        console.warn(`[planner] Failed to send pop-in reminder for ${row.id}:`, err);
      }
    }

    return sentCount;
  }

  startPopInReminderScheduler(pollMs = 5 * 60 * 1000): void {
    if (this.reminderTimer) return;
    const intervalMs = Math.max(pollMs, 10_000);
    this.reminderTimer = setInterval(() => {
      void this.processPopInContactReminders().catch((err) => {
        console.warn('[planner] Pop-in reminder poll error:', err);
      });
    }, intervalMs);
    this.reminderTimer.unref?.();
  }

  stopPopInReminderScheduler(): void {
    if (this.reminderTimer) {
      clearInterval(this.reminderTimer);
      this.reminderTimer = null;
    }
  }
}
