import crypto from 'node:crypto';
import { Type, type FunctionDeclaration } from '@google/genai';
import type { InlineReport, ModelTier, ThreadDomain, TodoPriority, WebSearchResult } from '@ridgy/shared';
import type { MemoryService } from '../modules/memory/memory.service.js';
import type { TodosService } from '../modules/todos/todos.service.js';
import type { CalendarService } from '../modules/google/calendar.service.js';
import type { GmailService } from '../modules/google/gmail.service.js';

export interface ToolServices {
  memoryService: MemoryService;
  todosService: TodosService;
  calendarService: CalendarService;
  gmailService: GmailService;
}

export interface ToolExecutionContext {
  userId: string;
  memoryConversationId: string;
  modelTier: ModelTier;
  gmailSendEnabled: boolean;
  defaultTimezone: string;
  onReportCreated: (report: InlineReport) => void;
  escalateToNeon: (prompt: string, contextNotes?: string) => Promise<string>;
  webSearch: (query: string) => Promise<WebSearchResult>;
}

export function buildAgentToolDeclarations(
  modelTier: ModelTier,
  opts: { gmailSendEnabled?: boolean } = {}
): FunctionDeclaration[] {
  const tools: FunctionDeclaration[] = [
    {
      name: 'web_search',
      description:
        'Search the live web using Google Search grounding to retrieve up-to-date, verified facts, local business listings, news, prices, or documentation with source URLs. Always use this instead of guessing or fabricating live data.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          query: {
            type: Type.STRING,
            description: 'Specific search query to look up on the live web.',
          },
        },
        required: ['query'],
      },
    },
    {
      name: 'recall_memory',
      description:
        'Search Ridgy long-term personal memory (semantic + entity graph + story history). Use when the user references past people, projects, decisions, preferences, or events not already in the Passive Briefing.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          query: {
            type: Type.STRING,
            description: 'Natural language query for what to recall.',
          },
          entity: {
            type: Type.STRING,
            description: 'Optional person, organization, place, or project name to anchor recall.',
          },
          limit: {
            type: Type.NUMBER,
            description: 'Max memories to return (default 8).',
          },
        },
        required: ['query'],
      },
    },
    {
      name: 'save_memory',
      description:
        'Immediately persist an important fact, decision, preference, goal, relationship, or upcoming event to long-term memory when the user explicitly asks to remember something or shares a pivotal update.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          content: {
            type: Type.STRING,
            description: 'Clear, self-contained statement of the memory to store.',
          },
          kind: {
            type: Type.STRING,
            description:
              'One of: fact, event, decision, preference, goal, relationship, feeling, identity.',
          },
          durability: {
            type: Type.STRING,
            description: 'One of: permanent, long_term, short_term, ephemeral.',
          },
          event_date: {
            type: Type.STRING,
            description: 'Optional YYYY-MM-DD date if this is a dated event.',
          },
        },
        required: ['content'],
      },
    },
    {
      name: 'create_todo',
      description:
        'Create a todo item or scheduled reminder for the user. Use whenever the user asks to add a task, follow-up, or reminder ("remind me to…", "add to my todo list…").',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Concise action title for the todo or reminder.' },
          notes: { type: Type.STRING, description: 'Optional extra details or context.' },
          priority: { type: Type.STRING, description: 'One of: low, normal, high (default normal).' },
          domain: { type: Type.STRING, description: 'One of: general, dev, work, personal, entertainment.' },
          due_at: { type: Type.STRING, description: 'Optional ISO-8601 due date/time.' },
          remind_at: { type: Type.STRING, description: 'Optional ISO-8601 timestamp to send a push notification reminder.' },
        },
        required: ['title'],
      },
    },
    {
      name: 'list_todos',
      description: 'List the user’s open or completed todos and upcoming reminders.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          status: { type: Type.STRING, description: 'Filter by status: open or done (default open).' },
          domain: { type: Type.STRING, description: 'Optional domain filter.' },
        },
      },
    },
    {
      name: 'complete_todo',
      description: 'Mark a todo or reminder as completed by its ID.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          todo_id: { type: Type.STRING, description: 'UUID of the todo item to mark done.' },
        },
        required: ['todo_id'],
      },
    },
    // === Slice 3: Google Calendar + Gmail (Multi-Account) ===
    {
      name: 'calendar_list_events',
      description:
        'List upcoming or date-ranged Google Calendar events. Omit `account` to query ALL connected Google accounts (work + personal) merged chronologically.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          account: {
            type: Type.STRING,
            description: 'Optional account email or label (e.g. "work", "personal", "brianj@ridgetopai.net"). Omit for all accounts.',
          },
          time_min: { type: Type.STRING, description: 'Optional ISO-8601 start bound (defaults to now).' },
          time_max: { type: Type.STRING, description: 'Optional ISO-8601 end bound (defaults to +7 days).' },
          query: { type: Type.STRING, description: 'Optional free-text search filter.' },
          max_results: { type: Type.NUMBER, description: 'Max events per account (default 20).' },
        },
      },
    },
    {
      name: 'calendar_create_event',
      description: 'Create a new event on Google Calendar.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          account: { type: Type.STRING, description: 'Optional account email or label (defaults to primary account).' },
          summary: { type: Type.STRING, description: 'Event title.' },
          start: { type: Type.STRING, description: 'ISO-8601 datetime (or YYYY-MM-DD for all-day).' },
          end: { type: Type.STRING, description: 'ISO-8601 datetime (or YYYY-MM-DD for all-day).' },
          description: { type: Type.STRING, description: 'Optional event description/notes.' },
          location: { type: Type.STRING, description: 'Optional location or address.' },
          attendees: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Optional list of attendee email addresses.',
          },
        },
        required: ['summary', 'start', 'end'],
      },
    },
    {
      name: 'calendar_update_event',
      description: 'Update an existing Google Calendar event by event_id.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          account: { type: Type.STRING, description: 'Optional account email or label.' },
          event_id: { type: Type.STRING, description: 'Google Calendar event ID.' },
          summary: { type: Type.STRING, description: 'New title.' },
          start: { type: Type.STRING, description: 'New ISO-8601 start.' },
          end: { type: Type.STRING, description: 'New ISO-8601 end.' },
          description: { type: Type.STRING, description: 'New description.' },
          location: { type: Type.STRING, description: 'New location.' },
        },
        required: ['event_id'],
      },
    },
    {
      name: 'gmail_search',
      description:
        'Search Gmail messages across ALL connected Google accounts (or a specific account). Supports standard Gmail search operators (e.g. "from:rick newer_than:7d", "is:unread").',
      parameters: {
        type: Type.OBJECT,
        properties: {
          account: { type: Type.STRING, description: 'Optional account email or label. Omit to search all connected accounts.' },
          query: { type: Type.STRING, description: 'Gmail search query (default: recent inbox messages).' },
          max_results: { type: Type.NUMBER, description: 'Max results per account (default 10).' },
        },
      },
    },
    {
      name: 'gmail_read_thread',
      description: 'Read the full text of a Gmail thread by thread_id.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          thread_id: { type: Type.STRING, description: 'Gmail threadId from gmail_search.' },
          account: { type: Type.STRING, description: 'Optional account email or label.' },
        },
        required: ['thread_id'],
      },
    },
    {
      name: 'gmail_create_draft',
      description:
        'Create a Gmail draft (does NOT send — saves directly to Drafts so the user can review and send). Always prefer this over sending unless sending is explicitly enabled and requested.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          account: { type: Type.STRING, description: 'Optional account email or label (defaults to primary).' },
          to: { type: Type.STRING, description: 'Recipient email address.' },
          subject: { type: Type.STRING, description: 'Email subject line.' },
          body: { type: Type.STRING, description: 'Plain-text email body.' },
          thread_id: { type: Type.STRING, description: 'Optional Gmail threadId if replying to a thread.' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
    {
      name: 'create_report',
      description:
        'Create a structured inline Markdown Report View attached to this response. Use for substantial summaries, plans, comparisons, checklists, briefings, or reference documents that the user will want to read cleanly, copy, or export to PDF.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Short descriptive title for the report card.' },
          markdown: { type: Type.STRING, description: 'Full GitHub-flavored Markdown body of the report.' },
        },
        required: ['title', 'markdown'],
      },
    },
  ];

  // Only expose gmail_send when user explicitly enables it in Settings (off by default = draft-only)
  if (opts.gmailSendEnabled) {
    tools.push({
      name: 'gmail_send',
      description:
        'Send an email directly via Gmail. ONLY call this when the user explicitly confirms they want the email sent now.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          account: { type: Type.STRING, description: 'Optional account email or label (defaults to primary).' },
          to: { type: Type.STRING, description: 'Recipient email address.' },
          subject: { type: Type.STRING, description: 'Email subject line.' },
          body: { type: Type.STRING, description: 'Plain-text email body.' },
          thread_id: { type: Type.STRING, description: 'Optional Gmail threadId if replying.' },
        },
        required: ['to', 'subject', 'body'],
      },
    });
  }

  // Architecture hook: Hydrogen can autonomously escalate hard reasoning to Neon
  if (modelTier === 'hydrogen') {
    tools.push({
      name: 'escalate_to_neon',
      description:
        'Escalate a complex reasoning, architecture, math, or deep-analysis subtask to Gemini Neon and return its analysis so you can present a thorough answer.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          prompt: { type: Type.STRING, description: 'The complex question or analysis task to hand to Gemini Neon.' },
          context: { type: Type.STRING, description: 'Optional relevant background context for Neon.' },
        },
        required: ['prompt'],
      },
    });
  }

  return tools;
}

export async function executeAgentTool(
  name: string,
  args: Record<string, unknown>,
  services: ToolServices,
  ctx: ToolExecutionContext
): Promise<Record<string, unknown>> {
  const { memoryService, todosService, calendarService, gmailService } = services;

  switch (name) {
    case 'web_search': {
      const query = String(args.query ?? '').trim();
      if (!query) return { ok: false, error: 'query is required' };
      try {
        const res = await ctx.webSearch(query);
        return { ok: true, query: res.query, summary: res.summary, sources: res.sources };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Web search failed' };
      }
    }

    case 'recall_memory': {
      const query = String(args.query ?? '').trim();
      if (!query) return { ok: false, error: 'query is required' };
      try {
        const res = await memoryService.recallMemory(ctx.userId, {
          query,
          entity: typeof args.entity === 'string' ? args.entity : undefined,
          limit: typeof args.limit === 'number' ? args.limit : 8,
        });
        return {
          ok: true,
          briefing: res.briefing,
          matchCount: res.story.length,
          dormantRescued: res.dormantRescued,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Memory recall unavailable' };
      }
    }

    case 'save_memory': {
      const content = String(args.content ?? '').trim();
      if (!content) return { ok: false, error: 'content is required' };
      try {
        const res = await memoryService.saveMemory(ctx.userId, {
          content,
          kind: typeof args.kind === 'string' ? (args.kind as never) : 'fact',
          durability: typeof args.durability === 'string' ? (args.durability as never) : 'long_term',
          event_date: typeof args.event_date === 'string' ? args.event_date : null,
          conversationId: ctx.memoryConversationId,
        });
        return {
          ok: true,
          memoryId: res.memory.id,
          deduped: res.deduped,
          edgesCreated: res.edgesCreated,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Memory save unavailable' };
      }
    }

    case 'create_todo': {
      const title = String(args.title ?? '').trim();
      if (!title) return { ok: false, error: 'title is required' };
      try {
        const todo = await todosService.createTodo(ctx.userId, {
          title,
          notes: typeof args.notes === 'string' ? args.notes : null,
          priority: (typeof args.priority === 'string' ? args.priority : 'normal') as TodoPriority,
          domain: (typeof args.domain === 'string' ? args.domain : 'general') as ThreadDomain,
          dueAt: typeof args.due_at === 'string' ? args.due_at : null,
          remindAt: typeof args.remind_at === 'string' ? args.remind_at : null,
        });
        return { ok: true, todo };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to create todo' };
      }
    }

    case 'list_todos': {
      try {
        const status = args.status === 'done' ? 'done' : 'open';
        const domain = typeof args.domain === 'string' ? (args.domain as ThreadDomain) : undefined;
        const todos = await todosService.listTodos(ctx.userId, { status, domain, limit: 30 });
        return { ok: true, count: todos.length, todos };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to list todos' };
      }
    }

    case 'complete_todo': {
      const todoId = String(args.todo_id ?? '').trim();
      if (!todoId) return { ok: false, error: 'todo_id is required' };
      try {
        const todo = await todosService.updateTodo(ctx.userId, todoId, { status: 'done' });
        return { ok: true, todo };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to complete todo' };
      }
    }

    case 'calendar_list_events': {
      try {
        const events = await calendarService.listEvents(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          timeMin: typeof args.time_min === 'string' ? args.time_min : undefined,
          timeMax: typeof args.time_max === 'string' ? args.time_max : undefined,
          query: typeof args.query === 'string' ? args.query : undefined,
          maxResults: typeof args.max_results === 'number' ? args.max_results : undefined,
        });
        return { ok: true, count: events.length, events };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Calendar list failed' };
      }
    }

    case 'calendar_create_event': {
      const summary = String(args.summary ?? '').trim();
      const start = String(args.start ?? '').trim();
      const end = String(args.end ?? '').trim();
      if (!summary || !start || !end) {
        return { ok: false, error: 'summary, start, and end are required' };
      }
      try {
        const event = await calendarService.createEvent(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          summary,
          start,
          end,
          description: typeof args.description === 'string' ? args.description : undefined,
          location: typeof args.location === 'string' ? args.location : undefined,
          attendees: Array.isArray(args.attendees) ? args.attendees.map(String) : undefined,
          timeZone: ctx.defaultTimezone,
        });
        return { ok: true, event };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Calendar create failed' };
      }
    }

    case 'calendar_update_event': {
      const eventId = String(args.event_id ?? '').trim();
      if (!eventId) return { ok: false, error: 'event_id is required' };
      try {
        const event = await calendarService.updateEvent(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          eventId,
          summary: typeof args.summary === 'string' ? args.summary : undefined,
          start: typeof args.start === 'string' ? args.start : undefined,
          end: typeof args.end === 'string' ? args.end : undefined,
          description: typeof args.description === 'string' ? args.description : undefined,
          location: typeof args.location === 'string' ? args.location : undefined,
          timeZone: ctx.defaultTimezone,
        });
        return { ok: true, event };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Calendar update failed' };
      }
    }

    case 'gmail_search': {
      try {
        const messages = await gmailService.searchMessages(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          query: typeof args.query === 'string' ? args.query : undefined,
          maxResults: typeof args.max_results === 'number' ? args.max_results : 10,
        });
        return { ok: true, count: messages.length, messages };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Gmail search failed' };
      }
    }

    case 'gmail_read_thread': {
      const threadId = String(args.thread_id ?? '').trim();
      if (!threadId) return { ok: false, error: 'thread_id is required' };
      try {
        const thread = await gmailService.readThread(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          threadId,
        });
        return { ok: true, thread };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Gmail thread read failed' };
      }
    }

    case 'gmail_create_draft': {
      const to = String(args.to ?? '').trim();
      const subject = String(args.subject ?? '').trim();
      const body = String(args.body ?? '').trim();
      if (!to || !subject || !body) {
        return { ok: false, error: 'to, subject, and body are required' };
      }
      try {
        const draft = await gmailService.createDraft(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          to,
          subject,
          body,
          threadId: typeof args.thread_id === 'string' ? args.thread_id : undefined,
        });
        return { ok: true, draft };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Gmail draft failed' };
      }
    }

    case 'gmail_send': {
      if (!ctx.gmailSendEnabled) {
        return {
          ok: false,
          error:
            'Direct Gmail sending is currently disabled in Ridgy Settings (draft-only mode). Use gmail_create_draft instead.',
        };
      }
      const to = String(args.to ?? '').trim();
      const subject = String(args.subject ?? '').trim();
      const body = String(args.body ?? '').trim();
      if (!to || !subject || !body) {
        return { ok: false, error: 'to, subject, and body are required' };
      }
      try {
        const sent = await gmailService.sendEmail(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          to,
          subject,
          body,
          threadId: typeof args.thread_id === 'string' ? args.thread_id : undefined,
        });
        return { ok: true, sent };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Gmail send failed' };
      }
    }

    case 'create_report': {
      const title = String(args.title ?? 'Report').trim() || 'Report';
      const markdown = String(args.markdown ?? '').trim();
      const report: InlineReport = {
        id: crypto.randomUUID(),
        title,
        markdown,
        createdAt: new Date().toISOString(),
      };
      ctx.onReportCreated(report);
      return {
        ok: true,
        reportId: report.id,
        title: report.title,
        note: 'Report attached inline to this MRP. Reference it briefly in your reply rather than repeating all of its content.',
      };
    }

    case 'escalate_to_neon': {
      const prompt = String(args.prompt ?? '').trim();
      if (!prompt) return { ok: false, error: 'prompt is required' };
      const contextNotes = typeof args.context === 'string' ? args.context : undefined;
      const analysis = await ctx.escalateToNeon(prompt, contextNotes);
      return { ok: true, model: 'neon', analysis };
    }

    default:
      return { ok: false, error: `Unknown tool: ${name}` };
  }
}
