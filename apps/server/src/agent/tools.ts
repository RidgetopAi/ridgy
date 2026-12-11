import crypto from 'node:crypto';
import { Type, type FunctionDeclaration } from '@google/genai';
import type { InlineReport, ModelTier, ThreadDomain, TodoPriority, WebSearchResult } from '@ridgy/shared';
import type { MemoryService } from '../modules/memory/memory.service.js';
import type { TodosService } from '../modules/todos/todos.service.js';

export interface ToolExecutionContext {
  userId: string;
  memoryConversationId: string;
  modelTier: ModelTier;
  onReportCreated: (report: InlineReport) => void;
  escalateToNeon: (prompt: string, contextNotes?: string) => Promise<string>;
  webSearch: (query: string) => Promise<WebSearchResult>;
}

export function buildAgentToolDeclarations(modelTier: ModelTier): FunctionDeclaration[] {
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
          title: {
            type: Type.STRING,
            description: 'Concise action title for the todo or reminder.',
          },
          notes: {
            type: Type.STRING,
            description: 'Optional extra details or context.',
          },
          priority: {
            type: Type.STRING,
            description: 'One of: low, normal, high (default normal).',
          },
          domain: {
            type: Type.STRING,
            description: 'One of: general, dev, work, personal, entertainment.',
          },
          due_at: {
            type: Type.STRING,
            description: 'Optional ISO-8601 due date/time (e.g. 2026-12-12T17:00:00Z).',
          },
          remind_at: {
            type: Type.STRING,
            description: 'Optional ISO-8601 timestamp to send a push notification reminder.',
          },
        },
        required: ['title'],
      },
    },
    {
      name: 'list_todos',
      description:
        'List the user’s open or completed todos and upcoming reminders.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          status: {
            type: Type.STRING,
            description: 'Filter by status: open or done (default open).',
          },
          domain: {
            type: Type.STRING,
            description: 'Optional domain filter: general, dev, work, personal, entertainment.',
          },
        },
      },
    },
    {
      name: 'complete_todo',
      description: 'Mark a todo or reminder as completed by its ID.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          todo_id: {
            type: Type.STRING,
            description: 'UUID of the todo item to mark done.',
          },
        },
        required: ['todo_id'],
      },
    },
    {
      name: 'create_report',
      description:
        'Create a structured inline Markdown Report View attached to this response. Use for substantial summaries, plans, comparisons, checklists, briefings, or reference documents that the user will want to read cleanly, copy, or export to PDF.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: 'Short descriptive title for the report card.',
          },
          markdown: {
            type: Type.STRING,
            description: 'Full GitHub-flavored Markdown body of the report.',
          },
        },
        required: ['title', 'markdown'],
      },
    },
  ];

  // Architecture hook: Hydrogen can autonomously escalate hard reasoning to Neon
  if (modelTier === 'hydrogen') {
    tools.push({
      name: 'escalate_to_neon',
      description:
        'Escalate a complex reasoning, architecture, math, or deep-analysis subtask to Gemini Neon and return its analysis so you can present a thorough answer.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          prompt: {
            type: Type.STRING,
            description: 'The complex question or analysis task to hand to Gemini Neon.',
          },
          context: {
            type: Type.STRING,
            description: 'Optional relevant background context for Neon.',
          },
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
  memoryService: MemoryService,
  todosService: TodosService,
  ctx: ToolExecutionContext
): Promise<Record<string, unknown>> {
  switch (name) {
    case 'web_search': {
      const query = String(args.query ?? '').trim();
      if (!query) return { ok: false, error: 'query is required' };
      try {
        const res = await ctx.webSearch(query);
        return {
          ok: true,
          query: res.query,
          summary: res.summary,
          sources: res.sources,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Web search failed',
        };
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
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Memory recall unavailable',
        };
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
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Memory save unavailable',
        };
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
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to create todo',
        };
      }
    }

    case 'list_todos': {
      try {
        const status = args.status === 'done' ? 'done' : 'open';
        const domain = typeof args.domain === 'string' ? (args.domain as ThreadDomain) : undefined;
        const todos = await todosService.listTodos(ctx.userId, { status, domain, limit: 30 });
        return { ok: true, count: todos.length, todos };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to list todos',
        };
      }
    }

    case 'complete_todo': {
      const todoId = String(args.todo_id ?? '').trim();
      if (!todoId) return { ok: false, error: 'todo_id is required' };
      try {
        const todo = await todosService.updateTodo(ctx.userId, todoId, { status: 'done' });
        return { ok: true, todo };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to complete todo',
        };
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
      return {
        ok: true,
        model: 'neon',
        analysis,
      };
    }

    default:
      return { ok: false, error: `Unknown tool: ${name}` };
  }
}
