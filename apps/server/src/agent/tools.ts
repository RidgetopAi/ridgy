import crypto from 'node:crypto';
import { Type, type FunctionDeclaration } from '@google/genai';
import type {
  InlineReport,
  ModelTier,
  PlannerSlotKey,
  ThreadDomain,
  TodoPriority,
  WebSearchResult,
} from '@ridgy/shared';
import type { MemoryService } from '../modules/memory/memory.service.js';
import type { TodosService } from '../modules/todos/todos.service.js';
import type { CalendarService } from '../modules/google/calendar.service.js';
import type { GmailService } from '../modules/google/gmail.service.js';
import type { DocsService } from '../modules/docs/docs.service.js';
import type { MandrelBridgeService } from '../modules/mandrel/mandrel.service.js';
import type { PlannerService } from '../modules/planner/planner.service.js';

export interface ToolServices {
  memoryService: MemoryService;
  todosService: TodosService;
  calendarService: CalendarService;
  gmailService: GmailService;
  docsService: DocsService;
  mandrelService: MandrelBridgeService;
  plannerService: PlannerService;
}

export interface ToolExecutionContext {
  userId: string;
  memoryConversationId: string;
  modelTier: ModelTier;
  gmailSendEnabled: boolean;
  mandrelEnabled: boolean;
  mandrelDefaultProject: string | null;
  defaultTimezone: string;
  onReportCreated: (report: InlineReport) => void;
  escalateToNeon: (prompt: string, contextNotes?: string) => Promise<string>;
  webSearch: (query: string) => Promise<WebSearchResult>;
}

export function buildAgentToolDeclarations(
  modelTier: ModelTier,
  opts: { gmailSendEnabled?: boolean; mandrelEnabled?: boolean } = {}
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
    // === Slice 4: Uploaded Docs / Files ===
    {
      name: 'docs_list',
      description:
        'List the user’s uploaded documents (PDFs, price sheets, CSVs, Markdown/text notes) with their IDs, titles, filenames, and sizes.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    {
      name: 'docs_search',
      description:
        'Search inside the user’s uploaded documents (PDFs, price sheets, specs, notes) using hybrid semantic + keyword search.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          query: { type: Type.STRING, description: 'What to look up inside uploaded documents.' },
          document_id: { type: Type.STRING, description: 'Optional UUID to restrict search to one document.' },
          limit: { type: Type.NUMBER, description: 'Max matching excerpts to return (default 6).' },
        },
        required: ['query'],
      },
    },
    {
      name: 'docs_read',
      description: 'Read the full (or sliced) extracted text of an uploaded document by document_id.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          document_id: { type: Type.STRING, description: 'UUID of the uploaded document.' },
          offset: { type: Type.NUMBER, description: 'Optional character offset (default 0).' },
          limit: { type: Type.NUMBER, description: 'Optional max characters to return (default 12000).' },
        },
        required: ['document_id'],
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

  // Expose Mandrel Bridge tools only when user enables Mandrel in Settings
  if (opts.mandrelEnabled) {
    tools.push(
      {
        name: 'mandrel_briefing',
        description:
          'Fetch the live project briefing (latest handoff, open tasks, standing decisions) from Brian’s Mandrel engineering memory.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            project: { type: Type.STRING, description: 'Optional Mandrel project name (e.g. "ridgy").' },
          },
        },
      },
      {
        name: 'mandrel_search',
        description: 'Search across Brian’s Mandrel engineering memory (contexts, decisions, tasks).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Search query for Mandrel.' },
            project: { type: Type.STRING, description: 'Optional Mandrel project name.' },
          },
          required: ['query'],
        },
      },
      {
        name: 'mandrel_store',
        description:
          'Store a note, idea, or engineering context directly into Brian’s Mandrel persistent memory.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            content: { type: Type.STRING, description: 'Content to store in Mandrel.' },
            type: { type: Type.STRING, description: 'Context type: note, planning, discussion, lessons, milestone (default note).' },
            tags: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'Optional tags.' },
            project: { type: Type.STRING, description: 'Optional Mandrel project name.' },
          },
          required: ['content'],
        },
      }
    );
  }

  // Territory Planner & Daily Scheduling Standard tools
  tools.push(
    {
      name: 'planner_list_accounts',
      description:
        'Search or list accounts from the user Master Account List (with city, contact, phone, credit line, and last visited/scheduled date). Great for picking nearby pop-ins or finding overdue accounts.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          search: {
            type: Type.STRING,
            description: 'Optional filter by account name, DBA/T/A, account code, city, or contact.',
          },
          city: {
            type: Type.STRING,
            description: 'Optional exact city name filter (e.g., "Roanoke", "Lynchburg", "Charlottesville").',
          },
          sort: {
            type: Type.STRING,
            description: 'Sort order: "name" (default), "credit", or "least_visited".',
          },
          limit: {
            type: Type.NUMBER,
            description: 'Max accounts to return (default 25).',
          },
        },
      },
    },
    {
      name: 'planner_get_schedule',
      description:
        'Read the user Daily Scheduling Standard planner blocks for a date range (YYYY-MM-DD to YYYY-MM-DD). Slots: pop_in_1 (8:00-8:45 AM), prep_1 (8:45-10:00 AM), meeting_1 (10:00 AM-12:00 PM), lunch_admin (12:00-1:00 PM), pop_in_2 (1:00-1:45 PM), prep_2 (1:45-2:30 PM), meeting_2 (2:30-4:30 PM), follow_through (4:30 PM+).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          start_date: {
            type: Type.STRING,
            description: 'Start date YYYY-MM-DD (inclusive).',
          },
          end_date: {
            type: Type.STRING,
            description: 'End date YYYY-MM-DD (inclusive). Defaults to start_date if omitted.',
          },
        },
        required: ['start_date'],
      },
    },
    {
      name: 'planner_set_block',
      description:
        'Schedule or update a block in the Daily Scheduling Standard planner. Can attach an account from Master Account List (via account_query or account_id) or a freeform title, set Purpose notes, Outcome/CRM notes, Contacted Prior flag, Completed status, custom time override, and optionally sync to Google Calendar.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          plan_date: {
            type: Type.STRING,
            description: 'Target date in YYYY-MM-DD format.',
          },
          slot_key: {
            type: Type.STRING,
            description:
              'One of: pop_in_1 (8:00-8:45 AM), prep_1, meeting_1 (10:00 AM-12:00 PM), lunch_admin, pop_in_2 (1:00-1:45 PM), prep_2, meeting_2 (2:30-4:30 PM), follow_through.',
          },
          account_query: {
            type: Type.STRING,
            description:
              'Account name, DBA, or code to look up and link from Master Account List (e.g., "Central VA Flooring", "CARP411ROA").',
          },
          account_id: {
            type: Type.STRING,
            description: 'Optional exact Account UUID if already known from planner_list_accounts.',
          },
          title: {
            type: Type.STRING,
            description: 'Optional custom or freeform title (auto-filled from linked account if omitted).',
          },
          purpose: {
            type: Type.STRING,
            description: 'Visit purpose / agenda notes (e.g., "PK training, review LVP displays, ask for sundries").',
          },
          outcome_notes: {
            type: Type.STRING,
            description: 'Optional post-visit CRM / ACTIVITIES notes.',
          },
          custom_start_time: {
            type: Type.STRING,
            description: 'Optional custom start time override (e.g., "10:30" or "11:00 AM").',
          },
          custom_end_time: {
            type: Type.STRING,
            description: 'Optional custom end time override (e.g., "12:30" or "1:00 PM").',
          },
          contacted_prior: {
            type: Type.BOOLEAN,
            description: 'Whether the dealer was contacted prior (important for Pop-in #1 / Pop-in #2).',
          },
          completed: {
            type: Type.BOOLEAN,
            description: 'Mark visit/block as completed.',
          },
          sync_to_calendar: {
            type: Type.BOOLEAN,
            description: 'If true, also create/update the corresponding Google Calendar event.',
          },
        },
        required: ['plan_date', 'slot_key'],
      },
    },
    {
      name: 'planner_clear_block',
      description: 'Clear/remove a scheduled block from a specific date and slot_key.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          plan_date: {
            type: Type.STRING,
            description: 'Date in YYYY-MM-DD format.',
          },
          slot_key: {
            type: Type.STRING,
            description: 'Slot key to clear (pop_in_1, meeting_1, pop_in_2, meeting_2, etc.).',
          },
        },
        required: ['plan_date', 'slot_key'],
      },
    },
    {
      name: 'planner_sync_accounts',
      description:
        'Parse and sync the Master Account List document from Ridgy Docs into the structured Planner Accounts table.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          document_id: {
            type: Type.STRING,
            description: 'Optional specific document UUID. Auto-detects Master_Account_List if omitted.',
          },
        },
      },
    }
  );

  // Architecture hook: Helium can autonomously escalate hard reasoning to Neon
  if (modelTier === 'helium') {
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
  const {
    memoryService,
    todosService,
    calendarService,
    gmailService,
    docsService,
    mandrelService,
    plannerService,
  } = services;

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
        const { events, accountErrors } = await calendarService.listEvents(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          timeMin: typeof args.time_min === 'string' ? args.time_min : undefined,
          timeMax: typeof args.time_max === 'string' ? args.time_max : undefined,
          query: typeof args.query === 'string' ? args.query : undefined,
          maxResults: typeof args.max_results === 'number' ? args.max_results : undefined,
        });
        return {
          ok: true,
          count: events.length,
          events,
          ...(accountErrors.length > 0 ? { accountErrors } : {}),
        };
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
        const { messages, accountErrors } = await gmailService.searchMessages(ctx.userId, {
          account: typeof args.account === 'string' ? args.account : undefined,
          query: typeof args.query === 'string' ? args.query : undefined,
          maxResults: typeof args.max_results === 'number' ? args.max_results : 10,
        });
        return {
          ok: true,
          count: messages.length,
          messages,
          ...(accountErrors.length > 0 ? { accountErrors } : {}),
        };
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

    case 'docs_list': {
      try {
        const documents = await docsService.listDocuments(ctx.userId);
        return { ok: true, count: documents.length, documents };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to list documents' };
      }
    }

    case 'docs_search': {
      const query = String(args.query ?? '').trim();
      if (!query) return { ok: false, error: 'query is required' };
      try {
        const hits = await docsService.searchDocuments(ctx.userId, {
          query,
          documentId: typeof args.document_id === 'string' ? args.document_id : undefined,
          limit: typeof args.limit === 'number' ? args.limit : 6,
        });
        return { ok: true, count: hits.length, hits };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Document search failed' };
      }
    }

    case 'docs_read': {
      const docId = String(args.document_id ?? '').trim();
      if (!docId) return { ok: false, error: 'document_id is required' };
      try {
        const doc = await docsService.getDocument(ctx.userId, docId);
        const offset = typeof args.offset === 'number' && args.offset > 0 ? args.offset : 0;
        const limit =
          typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 24000) : 12000;
        const slice = doc.contentText.slice(offset, offset + limit);
        return {
          ok: true,
          id: doc.id,
          title: doc.title,
          filename: doc.filename,
          totalChars: doc.charCount,
          offset,
          hasMore: offset + limit < doc.charCount,
          text: slice,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to read document' };
      }
    }

    case 'mandrel_briefing': {
      if (!ctx.mandrelEnabled) {
        return { ok: false, error: 'Mandrel Bridge is disabled in Ridgy Settings.' };
      }
      try {
        const project =
          typeof args.project === 'string' && args.project.trim()
            ? args.project.trim()
            : ctx.mandrelDefaultProject ?? undefined;
        const briefing = await mandrelService.getBriefing(project);
        return { ok: true, project: project ?? 'current', briefing };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Mandrel briefing failed' };
      }
    }

    case 'mandrel_search': {
      if (!ctx.mandrelEnabled) {
        return { ok: false, error: 'Mandrel Bridge is disabled in Ridgy Settings.' };
      }
      const query = String(args.query ?? '').trim();
      if (!query) return { ok: false, error: 'query is required' };
      try {
        const project =
          typeof args.project === 'string' && args.project.trim()
            ? args.project.trim()
            : ctx.mandrelDefaultProject ?? undefined;
        const output = await mandrelService.search(query, project);
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Mandrel search failed' };
      }
    }

    case 'mandrel_store': {
      if (!ctx.mandrelEnabled) {
        return { ok: false, error: 'Mandrel Bridge is disabled in Ridgy Settings.' };
      }
      const content = String(args.content ?? '').trim();
      if (!content) return { ok: false, error: 'content is required' };
      try {
        const project =
          typeof args.project === 'string' && args.project.trim()
            ? args.project.trim()
            : ctx.mandrelDefaultProject ?? undefined;
        const output = await mandrelService.storeContext({
          content,
          type: typeof args.type === 'string' ? args.type : 'note',
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          project,
        });
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Mandrel store failed' };
      }
    }

    case 'planner_list_accounts': {
      try {
        const sort =
          args.sort === 'credit' || args.sort === 'least_visited' ? args.sort : 'name';
        const accounts = await plannerService.listAccounts(ctx.userId, {
          search: typeof args.search === 'string' ? args.search : undefined,
          city: typeof args.city === 'string' ? args.city : undefined,
          sort,
          limit: typeof args.limit === 'number' ? args.limit : 25,
        });
        return { ok: true, count: accounts.length, accounts };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to list accounts' };
      }
    }

    case 'planner_get_schedule': {
      const startDate = String(args.start_date ?? '').trim();
      const endDate = String(args.end_date ?? startDate).trim();
      if (!startDate) return { ok: false, error: 'start_date (YYYY-MM-DD) is required' };
      try {
        const blocks = await plannerService.listBlocks(ctx.userId, { startDate, endDate });
        return { ok: true, startDate, endDate, count: blocks.length, blocks };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to get schedule' };
      }
    }

    case 'planner_set_block': {
      const planDate = String(args.plan_date ?? '').trim();
      const slotKey = String(args.slot_key ?? '').trim() as PlannerSlotKey;
      if (!planDate || !slotKey) {
        return { ok: false, error: 'plan_date and slot_key are required' };
      }
      try {
        let accountId: string | null | undefined =
          typeof args.account_id === 'string' && args.account_id.trim()
            ? args.account_id.trim()
            : undefined;
        let matchedAccountName: string | undefined;

        if (!accountId && typeof args.account_query === 'string' && args.account_query.trim()) {
          const found = await plannerService.findAccountByQuery(ctx.userId, args.account_query);
          if (found) {
            accountId = found.id;
            matchedAccountName = found.dbaName || found.name;
          }
        }

        const block = await plannerService.upsertBlock(ctx.userId, {
          planDate,
          slotKey,
          accountId,
          title:
            typeof args.title === 'string' && args.title.trim()
              ? args.title.trim()
              : matchedAccountName ?? (typeof args.account_query === 'string' ? args.account_query.trim() : undefined),
          purpose: typeof args.purpose === 'string' ? args.purpose : undefined,
          outcomeNotes: typeof args.outcome_notes === 'string' ? args.outcome_notes : undefined,
          customStartTime:
            typeof args.custom_start_time === 'string' ? args.custom_start_time : undefined,
          customEndTime:
            typeof args.custom_end_time === 'string' ? args.custom_end_time : undefined,
          contactedPrior:
            typeof args.contacted_prior === 'boolean' ? args.contacted_prior : undefined,
          completed: typeof args.completed === 'boolean' ? args.completed : undefined,
          syncToCalendar:
            typeof args.sync_to_calendar === 'boolean' ? args.sync_to_calendar : undefined,
        });
        return { ok: true, block };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to update planner block' };
      }
    }

    case 'planner_clear_block': {
      const planDate = String(args.plan_date ?? '').trim();
      const slotKey = String(args.slot_key ?? '').trim() as PlannerSlotKey;
      if (!planDate || !slotKey) {
        return { ok: false, error: 'plan_date and slot_key are required' };
      }
      try {
        const cleared = await plannerService.clearSlot(ctx.userId, planDate, slotKey);
        return { ok: true, cleared, planDate, slotKey };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to clear planner block' };
      }
    }

    case 'planner_sync_accounts': {
      try {
        const result = await plannerService.syncAccountsFromDocument(
          ctx.userId,
          typeof args.document_id === 'string' ? args.document_id : undefined
        );
        return {
          ok: true,
          documentTitle: result.documentTitle,
          parsedCount: result.parsedCount,
          upsertedCount: result.upsertedCount,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Account sync failed' };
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
