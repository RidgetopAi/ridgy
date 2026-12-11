import type { Pool } from 'pg';
import type {
  CreateTodoRequest,
  ThreadDomain,
  TodoItem,
  TodoPriority,
  TodoStatus,
  UpdateTodoRequest,
} from '@ridgy/shared';
import type { PushService } from './push.service.js';

interface TodoRow {
  id: string;
  user_id: string;
  title: string;
  notes: string | null;
  status: TodoStatus;
  priority: TodoPriority;
  domain: ThreadDomain;
  due_at: Date | null;
  remind_at: Date | null;
  reminded_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toTodoItem(row: TodoRow): TodoItem {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    notes: row.notes,
    status: row.status,
    priority: row.priority,
    domain: row.domain,
    dueAt: row.due_at ? row.due_at.toISOString() : null,
    remindAt: row.remind_at ? row.remind_at.toISOString() : null,
    remindedAt: row.reminded_at ? row.reminded_at.toISOString() : null,
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function parseOptionalDate(val: string | null | undefined): Date | null | undefined {
  if (val === undefined) return undefined;
  if (val === null || val === '') return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) {
    throw new TodoValidationError(`Invalid date/time: ${val}`);
  }
  return d;
}

export class TodoNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TodoNotFoundError';
  }
}

export class TodoValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TodoValidationError';
  }
}

export class TodosService {
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly pushService: PushService
  ) {}

  async listTodos(
    userId: string,
    opts: { status?: TodoStatus; domain?: ThreadDomain; limit?: number } = {}
  ): Promise<TodoItem[]> {
    const params: unknown[] = [userId];
    const clauses: string[] = ['user_id = $1'];

    if (opts.status) {
      params.push(opts.status);
      clauses.push(`status = $${params.length}`);
    }
    if (opts.domain) {
      params.push(opts.domain);
      clauses.push(`domain = $${params.length}`);
    }

    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200);
    params.push(limit);

    const res = await this.pool.query<TodoRow>(
      `SELECT * FROM todos
       WHERE ${clauses.join(' AND ')}
       ORDER BY
         CASE WHEN status = 'open' THEN 0 ELSE 1 END,
         CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
         due_at ASC NULLS LAST,
         created_at DESC
       LIMIT $${params.length}`,
      params
    );
    return res.rows.map(toTodoItem);
  }

  async createTodo(userId: string, input: CreateTodoRequest): Promise<TodoItem> {
    const title = input.title.trim();
    if (!title) throw new TodoValidationError('Todo title is required');

    const dueAt = parseOptionalDate(input.dueAt) ?? null;
    const remindAt = parseOptionalDate(input.remindAt) ?? null;

    const res = await this.pool.query<TodoRow>(
      `INSERT INTO todos (user_id, title, notes, priority, domain, due_at, remind_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        userId,
        title,
        input.notes?.trim() || null,
        input.priority ?? 'normal',
        input.domain ?? 'general',
        dueAt,
        remindAt,
      ]
    );
    return toTodoItem(res.rows[0]);
  }

  async updateTodo(userId: string, todoId: string, input: UpdateTodoRequest): Promise<TodoItem> {
    const existingRes = await this.pool.query<TodoRow>(
      'SELECT * FROM todos WHERE id = $1 AND user_id = $2',
      [todoId, userId]
    );
    const existing = existingRes.rows[0];
    if (!existing) throw new TodoNotFoundError('Todo not found');

    const nextTitle =
      input.title !== undefined ? input.title.trim() || existing.title : existing.title;
    const nextNotes = input.notes !== undefined ? input.notes?.trim() || null : existing.notes;
    const nextStatus = input.status ?? existing.status;
    const nextPriority = input.priority ?? existing.priority;
    const nextDomain = input.domain ?? existing.domain;

    const parsedDue = parseOptionalDate(input.dueAt);
    const nextDue = parsedDue === undefined ? existing.due_at : parsedDue;

    const parsedRemind = parseOptionalDate(input.remindAt);
    const nextRemind = parsedRemind === undefined ? existing.remind_at : parsedRemind;

    // If remindAt was rescheduled to a new time, clear reminded_at so it fires again
    const remindChanged =
      parsedRemind !== undefined &&
      (nextRemind?.getTime() ?? null) !== (existing.remind_at?.getTime() ?? null);
    const nextRemindedAt = remindChanged ? null : existing.reminded_at;

    const nextCompletedAt =
      nextStatus === 'done'
        ? existing.completed_at ?? new Date()
        : null;

    const res = await this.pool.query<TodoRow>(
      `UPDATE todos
       SET title = $1,
           notes = $2,
           status = $3,
           priority = $4,
           domain = $5,
           due_at = $6,
           remind_at = $7,
           reminded_at = $8,
           completed_at = $9,
           updated_at = NOW()
       WHERE id = $10 AND user_id = $11
       RETURNING *`,
      [
        nextTitle,
        nextNotes,
        nextStatus,
        nextPriority,
        nextDomain,
        nextDue,
        nextRemind,
        nextRemindedAt,
        nextCompletedAt,
        todoId,
        userId,
      ]
    );
    return toTodoItem(res.rows[0]);
  }

  async deleteTodo(userId: string, todoId: string): Promise<void> {
    const res = await this.pool.query('DELETE FROM todos WHERE id = $1 AND user_id = $2', [
      todoId,
      userId,
    ]);
    if ((res.rowCount ?? 0) === 0) {
      throw new TodoNotFoundError('Todo not found');
    }
  }

  /**
   * Claims and delivers any open todos whose `remind_at <= now` and haven't been reminded yet.
   * Marks `reminded_at` atomically so concurrent ticks never double-fire.
   */
  async processDueReminders(now: Date = new Date()): Promise<{
    processed: number;
    pushed: number;
  }> {
    const res = await this.pool.query<TodoRow>(
      `UPDATE todos
       SET reminded_at = $1, updated_at = NOW()
       WHERE id IN (
         SELECT id FROM todos
         WHERE status = 'open'
           AND remind_at IS NOT NULL
           AND reminded_at IS NULL
           AND remind_at <= $1
         ORDER BY remind_at ASC
         LIMIT 50
         FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [now]
    );

    let pushed = 0;
    for (const row of res.rows) {
      const delivery = await this.pushService.sendToUser(row.user_id, {
        title: `Reminder: ${row.title}`,
        body: row.notes || 'Due now in Ridgy',
        url: '/',
        tag: `todo-${row.id}`,
      });
      pushed += delivery.sent;
    }

    return { processed: res.rows.length, pushed };
  }

  startReminderScheduler(pollMs: number = 30_000): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.processDueReminders().catch((err) => {
        console.warn('[todos] Reminder poll error:', err);
      });
    }, pollMs);
    this.pollTimer.unref?.();
  }

  stopReminderScheduler(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
