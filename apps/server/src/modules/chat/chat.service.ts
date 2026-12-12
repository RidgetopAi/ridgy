import type { Pool } from 'pg';
import type {
  ChatStreamEvent,
  CreateThreadRequest,
  InlineReport,
  ModelTier,
  Mrp,
  MrpAttachment,
  Thread,
  ThreadDomain,
  UpdateMrpRequest,
  UpdateThreadRequest,
} from '@ridgy/shared';
import type { AgentClient } from '../../agent/gemini-client.js';
import {
  fallbackDeterministicSummary,
  formatCompactionPrompt,
  planBatchedCompaction,
} from '../../agent/compaction.js';
import type { MemoryService } from '../memory/memory.service.js';
import type { AttachmentsService } from '../attachments/attachments.service.js';

interface ThreadRow {
  id: string;
  user_id: string;
  memory_conversation_id: string | null;
  title: string;
  domain: ThreadDomain;
  archived: boolean;
  summary: string | null;
  summary_through_seq: number;
  created_at: Date;
  updated_at: Date;
  last_message_at: Date | null;
}

interface MrpRow {
  id: string;
  thread_id: string;
  user_id: string;
  seq: number;
  user_text: string;
  assistant_text: string;
  attachments?: MrpAttachment[];
  reports: InlineReport[];
  saved: boolean;
  saved_note: string | null;
  model: string | null;
  model_tier: ModelTier;
  created_at: Date;
}

function toThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    domain: row.domain,
    archived: row.archived,
    summary: row.summary,
    summaryThroughSeq: row.summary_through_seq,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    lastMessageAt: row.last_message_at ? row.last_message_at.toISOString() : null,
  };
}

function toMrp(row: MrpRow, attachmentsService?: AttachmentsService): Mrp {
  const rawAttachments = Array.isArray(row.attachments) ? row.attachments : [];
  return {
    id: row.id,
    threadId: row.thread_id,
    seq: row.seq,
    userText: row.user_text,
    assistantText: row.assistant_text,
    attachments: attachmentsService
      ? attachmentsService.refreshAttachmentUrls(rawAttachments)
      : rawAttachments,
    reports: Array.isArray(row.reports) ? row.reports : [],
    saved: row.saved,
    savedNote: row.saved_note,
    model: row.model,
    modelTier: row.model_tier,
    createdAt: row.created_at.toISOString(),
  };
}

function deriveThreadTitle(userText: string): string {
  const cleaned = userText.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 56) return cleaned || 'New Thread';
  return `${cleaned.slice(0, 53).trimEnd()}…`;
}

export class ChatNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatNotFoundError';
  }
}

export class ChatService {
  constructor(
    private readonly pool: Pool,
    private readonly memoryService: MemoryService,
    private readonly agentClient: AgentClient,
    private readonly compactionWindowSize: number = 12,
    private readonly attachmentsService?: AttachmentsService
  ) {}

  async listThreads(
    userId: string,
    opts: { archived?: boolean; domain?: ThreadDomain } = {}
  ): Promise<Thread[]> {
    const params: unknown[] = [userId];
    const clauses: string[] = ['user_id = $1'];

    if (typeof opts.archived === 'boolean') {
      params.push(opts.archived);
      clauses.push(`archived = $${params.length}`);
    }
    if (opts.domain) {
      params.push(opts.domain);
      clauses.push(`domain = $${params.length}`);
    }

    const res = await this.pool.query<ThreadRow>(
      `SELECT * FROM threads
       WHERE ${clauses.join(' AND ')}
       ORDER BY COALESCE(last_message_at, created_at) DESC`,
      params
    );
    return res.rows.map(toThread);
  }

  async createThread(userId: string, input: CreateThreadRequest = {}): Promise<Thread> {
    const title = input.title?.trim() || 'New Thread';
    const domain: ThreadDomain = input.domain ?? 'general';
    const memoryConvId = await this.memoryService.ensureConversation(userId, null);

    const res = await this.pool.query<ThreadRow>(
      `INSERT INTO threads (user_id, memory_conversation_id, title, domain)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [userId, memoryConvId, title, domain]
    );
    return toThread(res.rows[0]);
  }

  async getThreadRow(userId: string, threadId: string): Promise<ThreadRow> {
    const res = await this.pool.query<ThreadRow>(
      'SELECT * FROM threads WHERE id = $1 AND user_id = $2',
      [threadId, userId]
    );
    const row = res.rows[0];
    if (!row) throw new ChatNotFoundError('Thread not found');
    return row;
  }

  async updateThread(
    userId: string,
    threadId: string,
    input: UpdateThreadRequest
  ): Promise<Thread> {
    const existing = await this.getThreadRow(userId, threadId);
    const nextTitle = input.title !== undefined ? input.title.trim() || existing.title : existing.title;
    const nextDomain = input.domain ?? existing.domain;
    const nextArchived = input.archived ?? existing.archived;

    const res = await this.pool.query<ThreadRow>(
      `UPDATE threads
       SET title = $1, domain = $2, archived = $3, updated_at = NOW()
       WHERE id = $4 AND user_id = $5
       RETURNING *`,
      [nextTitle, nextDomain, nextArchived, threadId, userId]
    );
    return toThread(res.rows[0]);
  }

  async deleteThread(userId: string, threadId: string): Promise<void> {
    const res = await this.pool.query('DELETE FROM threads WHERE id = $1 AND user_id = $2', [
      threadId,
      userId,
    ]);
    if ((res.rowCount ?? 0) === 0) {
      throw new ChatNotFoundError('Thread not found');
    }
  }

  async listMrps(userId: string, threadId: string): Promise<Mrp[]> {
    await this.getThreadRow(userId, threadId);
    const res = await this.pool.query<MrpRow>(
      `SELECT * FROM mrps
       WHERE thread_id = $1 AND user_id = $2
       ORDER BY seq ASC`,
      [threadId, userId]
    );
    return res.rows.map((r) => toMrp(r, this.attachmentsService));
  }

  async listSavedMrps(userId: string): Promise<Array<Mrp & { threadTitle: string; threadDomain: ThreadDomain }>> {
    const res = await this.pool.query<
      MrpRow & { thread_title: string; thread_domain: ThreadDomain }
    >(
      `SELECT m.*, t.title AS thread_title, t.domain AS thread_domain
       FROM mrps m
       JOIN threads t ON t.id = m.thread_id
       WHERE m.user_id = $1 AND m.saved = TRUE
       ORDER BY m.created_at DESC`,
      [userId]
    );
    return res.rows.map((r) => ({
      ...toMrp(r, this.attachmentsService),
      threadTitle: r.thread_title,
      threadDomain: r.thread_domain,
    }));
  }

  async updateMrp(userId: string, mrpId: string, input: UpdateMrpRequest): Promise<Mrp> {
    const existingRes = await this.pool.query<MrpRow>(
      'SELECT * FROM mrps WHERE id = $1 AND user_id = $2',
      [mrpId, userId]
    );
    const existing = existingRes.rows[0];
    if (!existing) throw new ChatNotFoundError('MRP not found');

    const nextSaved = input.saved !== undefined ? input.saved : existing.saved;
    const nextNote = input.savedNote !== undefined ? input.savedNote : existing.saved_note;

    const res = await this.pool.query<MrpRow>(
      `UPDATE mrps
       SET saved = $1, saved_note = $2
       WHERE id = $3 AND user_id = $4
       RETURNING *`,
      [nextSaved, nextNote, mrpId, userId]
    );
    return toMrp(res.rows[0], this.attachmentsService);
  }

  async consolidateThread(userId: string, threadId: string) {
    const thread = await this.getThreadRow(userId, threadId);
    if (!thread.memory_conversation_id) {
      throw new ChatNotFoundError('Thread has no linked memory conversation');
    }
    return this.memoryService.consolidateConversation(thread.memory_conversation_id);
  }

  /**
   * Executes a single conversational turn as a first-class MRP with SSE callbacks:
   * 1. Allocates next seq & inserts pending MRP row
   * 2. Loads Passive Briefing + verbatim tail since summaryThroughSeq (cache-hot!)
   * 3. Streams Gemini Hydrogen (or Neon on escalation) with tool execution
   * 4. Finalizes MRP row + auto-titles thread on first turn
   * 5. Records turn in @ridgy/memory (triggers 15m AutoSleep timer)
   * 6. Runs cache-friendly batched compaction ONLY when uncompacted MRPs >= 2 * N
   */
  async streamTurn(
    userId: string,
    threadId: string,
    userText: string,
    modelTier: ModelTier,
    emit: (event: ChatStreamEvent) => void,
    attachmentIds: string[] = []
  ): Promise<Mrp> {
    const thread = await this.getThreadRow(userId, threadId);
    const memoryConvId = await this.memoryService.ensureConversation(
      userId,
      thread.memory_conversation_id
    );
    if (!thread.memory_conversation_id) {
      await this.pool.query('UPDATE threads SET memory_conversation_id = $1 WHERE id = $2', [
        memoryConvId,
        thread.id,
      ]);
    }

    // Resolve any attached images for this turn
    const { attachments, inlineImages } =
      this.attachmentsService && attachmentIds.length > 0
        ? await this.attachmentsService.resolveForTurn(userId, attachmentIds)
        : { attachments: [], inlineImages: [] };

    const effectiveUserText =
      userText.trim() ||
      (attachments.length > 0 ? 'Analyze the attached image(s).' : '');

    // Load prior MRPs (lossless in Postgres)
    const priorRes = await this.pool.query<MrpRow>(
      'SELECT * FROM mrps WHERE thread_id = $1 ORDER BY seq ASC',
      [thread.id]
    );
    const priorMrps = priorRes.rows.map((r) => toMrp(r, this.attachmentsService));
    const nextSeq = priorMrps.length > 0 ? priorMrps[priorMrps.length - 1].seq + 1 : 1;
    const modelId = this.agentClient.resolveModelId(modelTier);

    // Insert pending MRP row
    const insertRes = await this.pool.query<MrpRow>(
      `INSERT INTO mrps (thread_id, user_id, seq, user_text, assistant_text, attachments, reports, model, model_tier)
       VALUES ($1, $2, $3, $4, '', $5::jsonb, '[]'::jsonb, $6, $7)
       RETURNING *`,
      [
        thread.id,
        userId,
        nextSeq,
        effectiveUserText,
        JSON.stringify(attachments),
        modelId,
        modelTier,
      ]
    );
    const pendingMrp = insertRes.rows[0];

    if (this.attachmentsService && attachments.length > 0) {
      await this.attachmentsService.linkToMrp(
        userId,
        pendingMrp.id,
        attachments.map((a) => a.id)
      );
    }

    emit({
      type: 'mrp_started',
      mrpId: pendingMrp.id,
      seq: nextSeq,
      model: modelId,
      modelTier,
    });

    // Build cache-stable context window (only MRPs after summaryThroughSeq)
    const verbatimHistory = priorMrps.filter((m) => m.seq > thread.summary_through_seq);
    let passiveBriefing = '';
    try {
      const briefing = await this.memoryService.getPassiveBriefing(userId);
      passiveBriefing = briefing.text;
    } catch {
      passiveBriefing = '';
    }

    const turnResult = await this.agentClient.runTurn({
      userId,
      memoryConversationId: memoryConvId,
      modelTier,
      passiveBriefing,
      threadSummary: thread.summary,
      verbatimHistory,
      userText: effectiveUserText,
      inlineImages,
      onTextDelta: (delta) => emit({ type: 'text_delta', delta }),
      onToolCall: (name, status, detail) => emit({ type: 'tool_call', name, status, detail }),
      onReportCreated: (report) => emit({ type: 'report_created', report }),
    });

    // Finalize MRP row
    const finalizedRes = await this.pool.query<MrpRow>(
      `UPDATE mrps
       SET assistant_text = $1, reports = $2::jsonb, model = $3, model_tier = $4
       WHERE id = $5
       RETURNING *`,
      [
        turnResult.assistantText,
        JSON.stringify(turnResult.reports),
        turnResult.model,
        turnResult.modelTier,
        pendingMrp.id,
      ]
    );
    const completedMrp = toMrp(finalizedRes.rows[0], this.attachmentsService);

    // Update thread metadata & auto-title on first turn
    const shouldAutoTitle = nextSeq === 1 && thread.title === 'New Thread';
    await this.pool.query(
      `UPDATE threads
       SET title = CASE WHEN $1 THEN $2 ELSE title END,
           last_message_at = NOW(),
           updated_at = NOW()
       WHERE id = $3`,
      [shouldAutoTitle, deriveThreadTitle(effectiveUserText), thread.id]
    );

    // Feed @ridgy/memory (schedules 15-minute AutoSleep inactivity consolidation)
    try {
      const memoryUserText =
        attachments.length > 0
          ? `${effectiveUserText} [Attached images: ${attachments.map((a) => a.filename).join(', ')}]`
          : effectiveUserText;
      await this.memoryService.recordTurn(memoryConvId, memoryUserText, turnResult.assistantText);
    } catch (err) {
      console.warn('[chat] Failed to record turn in @ridgy/memory:', err);
    }

    // Cache-friendly batched compaction check (grows N -> 2N, then compacts oldest N)
    let compacted = false;
    const allMrps = [...priorMrps, completedMrp];
    const plan = planBatchedCompaction(
      allMrps,
      thread.summary_through_seq,
      this.compactionWindowSize
    );
    if (plan.shouldCompact) {
      const prompt = formatCompactionPrompt(thread.summary, plan.batchToCompact);
      const llmSummary = await this.agentClient.summarizeBatch(prompt);
      const nextSummary =
        llmSummary ?? fallbackDeterministicSummary(thread.summary, plan.batchToCompact);

      await this.pool.query(
        `UPDATE threads
         SET summary = $1, summary_through_seq = $2, updated_at = NOW()
         WHERE id = $3`,
        [nextSummary, plan.nextSummaryThroughSeq, thread.id]
      );
      compacted = true;
    }

    emit({ type: 'mrp_completed', mrp: completedMrp, compacted });
    return completedMrp;
  }
}
