import { GoogleGenAI, type Content, type Part } from '@google/genai';
import type { InlineReport, ModelTier, Mrp, WebSearchResult, WebSearchSource } from '@ridgy/shared';
import type { ServerConfig } from '../config/env.js';
import type { SettingsService } from '../modules/settings/settings.service.js';
import type { InlineImageInput } from '../modules/attachments/attachments.service.js';
import { buildAgentToolDeclarations, executeAgentTool, type ToolServices } from './tools.js';

export interface RunAgentTurnInput {
  userId: string;
  memoryConversationId: string;
  modelTier: ModelTier;
  passiveBriefing: string;
  threadSummary: string | null;
  verbatimHistory: Mrp[];
  userText: string;
  inlineImages?: InlineImageInput[];
  onTextDelta: (delta: string) => void;
  onToolCall: (name: string, status: 'running' | 'done', detail?: string) => void;
  onReportCreated: (report: InlineReport) => void;
}

export interface RunAgentTurnResult {
  assistantText: string;
  reports: InlineReport[];
  model: string;
  modelTier: ModelTier;
}

export interface AgentClient {
  resolveModelId(tier: ModelTier): string;
  runTurn(input: RunAgentTurnInput): Promise<RunAgentTurnResult>;
  summarizeBatch(prompt: string): Promise<string | null>;
  transcribeAudio(audioBase64: string, mimeType: string): Promise<{ text: string; model: string }>;
}

/**
 * Builds the cache-stable system instruction prefix.
 * Keeping system instructions + passive briefing + rolling thread summary at the
 * front ensures Gemini prompt caching stays hot across turns within a compaction epoch.
 */
export function buildSystemInstruction(
  passiveBriefing: string,
  threadSummary: string | null,
  modelTier: ModelTier
): string {
  const sections: string[] = [
    'You are Ridgy, a sharp, warm, trustworthy personal AI assistant.',
    'Be concise, direct, and grounded in what you actually know.',
    `Current date/time (ISO UTC): ${new Date().toISOString()}. Use this when interpreting relative dates like "tomorrow" or "next Tuesday".`,
    'Use `web_search` whenever the user asks for live web information, local business listings, current prices, news, or anything that should be verified rather than guessed — and cite source links when presenting results.',
    'Use `create_todo`, `list_todos`, and `complete_todo` when the user wants to track tasks, follow-ups, or scheduled push reminders.',
    'Use Google Calendar (`calendar_list_events`, `calendar_create_event`, `calendar_update_event`) and Gmail (`gmail_search`, `gmail_read_thread`, `gmail_create_draft`) tools when the user asks about their schedule, emails, or wants to draft a message.',
    'Use `docs_list`, `docs_search`, and `docs_read` when the user asks about uploaded PDFs, price sheets, specs, or documents.',
    'Use the Territory Planner tools (`planner_list_accounts`, `planner_get_schedule`, `planner_set_block`, `planner_clear_block`, `planner_sync_accounts`) when the user wants to plan their week/day, schedule pop-ins or dealer meetings, log visit purpose or parking-lot CRM outcomes, or find nearby/overdue accounts. Daily Scheduling Standard slots: `pop_in_1` (8:00-8:45 AM, always contact prior), `prep_1` (8:45-10:00 AM), `meeting_1` (10:00 AM-12:00 PM), `lunch_admin` (12:00-1:00 PM), `pop_in_2` (1:00-1:45 PM, always contact prior), `prep_2` (1:45-2:30 PM), `meeting_2` (2:30-4:30 PM), `follow_through` (4:30 PM+).',
    'When the user attaches images or field photos (flooring samples, showroom displays, room layouts, labels, receipts), inspect the visual details carefully and give concrete, practical observations.',
    'When a response calls for a structured document, plan, checklist, or comparison, call `create_report` to attach an inline Markdown Report View and keep your main chat reply brief.',
    'Use `recall_memory` when the user references past people, projects, or events not already shown in the Passive Briefing. Use `save_memory` when the user asks you to remember something important.',
    modelTier === 'neon'
      ? 'You are running on Gemini Neon (deep reasoning tier) by user request. Give thorough, well-reasoned answers.'
      : 'You are running on Gemini Hydrogen (fast conversational tier). For exceptionally complex analysis or multi-step reasoning, you may call `escalate_to_neon`.',
  ];

  if (passiveBriefing.trim()) {
    sections.push(`\n=== PASSIVE MEMORY BRIEFING ===\n${passiveBriefing.trim()}`);
  }

  if (threadSummary && threadSummary.trim()) {
    sections.push(`\n=== THREAD SUMMARY (EARLIER TURNS) ===\n${threadSummary.trim()}`);
  }

  return sections.join('\n');
}

export function buildConversationContents(
  verbatimHistory: Mrp[],
  userText: string,
  inlineImages: InlineImageInput[] = []
): Content[] {
  const contents: Content[] = [];
  for (const mrp of verbatimHistory) {
    const attachmentNote =
      mrp.attachments && mrp.attachments.length > 0
        ? `[Attached ${mrp.attachments.length} image(s): ${mrp.attachments.map((a) => a.filename).join(', ')}]\n`
        : '';
    contents.push({ role: 'user', parts: [{ text: `${attachmentNote}${mrp.userText}` }] });
    if (mrp.assistantText.trim()) {
      contents.push({ role: 'model', parts: [{ text: mrp.assistantText }] });
    }
  }

  const currentParts: Part[] = [];
  if (userText.trim()) {
    currentParts.push({ text: userText });
  } else if (inlineImages.length > 0) {
    currentParts.push({ text: 'Please inspect and describe the attached image(s).' });
  }
  for (const img of inlineImages) {
    currentParts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.dataBase64,
      },
    });
  }
  contents.push({ role: 'user', parts: currentParts });
  return contents;
}

export class GeminiAgentClient implements AgentClient {
  private readonly ai: GoogleGenAI | null;

  constructor(
    private readonly config: ServerConfig,
    private readonly toolServices: ToolServices,
    private readonly settingsService: SettingsService
  ) {
    this.ai = config.geminiApiKey ? new GoogleGenAI({ apiKey: config.geminiApiKey }) : null;
  }

  resolveModelId(tier: ModelTier): string {
    return tier === 'neon' ? this.config.geminiModelNeon : this.config.geminiModelHydrogen;
  }

  async runTurn(input: RunAgentTurnInput): Promise<RunAgentTurnResult> {
    const model = this.resolveModelId(input.modelTier);
    const reports: InlineReport[] = [];

    if (!this.ai) {
      return this.runMockTurn(input, model, reports);
    }

    const userSettings = await this.settingsService.getSettings(input.userId);
    const systemInstruction = buildSystemInstruction(
      input.passiveBriefing,
      input.threadSummary,
      input.modelTier
    );
    const contents = buildConversationContents(
      input.verbatimHistory,
      input.userText,
      input.inlineImages ?? []
    );
    const toolDeclarations = buildAgentToolDeclarations(input.modelTier, {
      gmailSendEnabled: userSettings.gmailSendEnabled,
      mandrelEnabled: userSettings.mandrelEnabled,
    });

    let fullText = '';
    const maxRounds = 5;

    for (let round = 0; round < maxRounds; round++) {
      const stream = await this.ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: toolDeclarations }],
        },
      });

      const functionCalls: Array<{
        id?: string;
        name: string;
        args: Record<string, unknown>;
      }> = [];
      const modelParts: Part[] = [];

      for await (const chunk of stream) {
        const rawParts = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const part of rawParts) {
          // Preserve raw Part objects verbatim (including thought & thoughtSignature
          // required by Gemini 4 thinking models for multi-turn tool calling).
          modelParts.push(part);

          if (part.text && !part.thought) {
            fullText += part.text;
            input.onTextDelta(part.text);
          }
          if (part.functionCall?.name) {
            functionCalls.push({
              id: part.functionCall.id,
              name: part.functionCall.name,
              args: (part.functionCall.args as Record<string, unknown>) ?? {},
            });
          }
        }
      }

      if (functionCalls.length === 0) {
        break;
      }

      // Append exact model tool-call turn (with thoughtSignature intact)
      contents.push({ role: 'model', parts: modelParts });

      // Execute tools and feed responses back
      const responseParts: Part[] = [];
      for (const fc of functionCalls) {
        input.onToolCall(fc.name, 'running');
        const result = await executeAgentTool(
          fc.name,
          fc.args,
          this.toolServices,
          {
            userId: input.userId,
            memoryConversationId: input.memoryConversationId,
            modelTier: input.modelTier,
            gmailSendEnabled: userSettings.gmailSendEnabled,
            mandrelEnabled: userSettings.mandrelEnabled,
            mandrelDefaultProject: userSettings.mandrelDefaultProject,
            defaultTimezone: userSettings.defaultTimezone,
            onReportCreated: (report) => {
              reports.push(report);
              input.onReportCreated(report);
            },
            escalateToNeon: async (prompt, contextNotes) => {
              return this.callNeonSubtask(prompt, contextNotes);
            },
            webSearch: async (query) => {
              return this.runWebSearch(query);
            },
          }
        );
        input.onToolCall(fc.name, 'done');
        responseParts.push({
          functionResponse: {
            ...(fc.id ? { id: fc.id } : {}),
            name: fc.name,
            response: result,
          },
        });
      }

      contents.push({ role: 'user', parts: responseParts });
    }

    return {
      assistantText: fullText.trim() || (reports.length > 0 ? 'I attached the report below.' : ''),
      reports,
      model,
      modelTier: input.modelTier,
    };
  }

  private async runWebSearch(query: string): Promise<WebSearchResult> {
    if (!this.ai) {
      return {
        query,
        summary: `[Web Search mock] Results for "${query}". Set GEMINI_API_KEY in .env for live Google Search grounding.`,
        sources: [{ title: 'Google Search Grounding (Mock)', url: 'https://example.com' }],
      };
    }

    const res = await this.ai.models.generateContent({
      model: this.config.geminiModelHydrogen,
      contents: query,
      config: {
        tools: [{ googleSearch: {} }],
        systemInstruction:
          'Return a concise, factual, up-to-date summary grounded strictly in the live Google Search results. Include concrete business names, locations, dates, and URLs when relevant.',
      },
    });

    const groundingChunks =
      res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
    const seen = new Set<string>();
    const sources: WebSearchSource[] = [];

    for (const chunk of groundingChunks) {
      const uri = chunk.web?.uri;
      if (!uri || seen.has(uri)) continue;
      seen.add(uri);
      sources.push({
        title: chunk.web?.title || uri,
        url: uri,
      });
    }

    return {
      query,
      summary: res.text?.trim() || 'No live search summary returned.',
      sources,
    };
  }

  private async callNeonSubtask(prompt: string, contextNotes?: string): Promise<string> {
    if (!this.ai) {
      return `[Neon Mock Analysis] Deep analysis for: ${prompt}`;
    }
    const res = await this.ai.models.generateContent({
      model: this.config.geminiModelNeon,
      contents: contextNotes ? `Context:\n${contextNotes}\n\nTask:\n${prompt}` : prompt,
      config: {
        systemInstruction:
          'You are Gemini Neon assisting Ridgy with a complex reasoning subtask. Provide a crisp, high-signal analysis.',
      },
    });
    return res.text?.trim() || 'No analysis returned.';
  }

  async summarizeBatch(prompt: string): Promise<string | null> {
    if (!this.ai) return null;
    try {
      const res = await this.ai.models.generateContent({
        model: this.config.geminiModelHydrogen,
        contents: prompt,
      });
      return res.text?.trim() || null;
    } catch (err) {
      console.warn('[agent] Batch compaction LLM call failed, using deterministic fallback:', err);
      return null;
    }
  }

  async transcribeAudio(
    audioBase64: string,
    mimeType: string
  ): Promise<{ text: string; model: string }> {
    const model = this.config.geminiModelStt;
    if (!this.ai) {
      return {
        text: '[Voice transcription ready — set GEMINI_API_KEY in .env to enable live Gemini audio STT]',
        model: `${model} (mock)`,
      };
    }

    const res = await this.ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: 'Transcribe the spoken audio accurately. Return ONLY the clean transcript text with punctuation and no commentary or timestamps.',
            },
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
          ],
        },
      ],
    });

    return {
      text: res.text?.trim() ?? '',
      model,
    };
  }

  /**
   * Deterministic local dev / test responder when GEMINI_API_KEY is not configured.
   * Supports inline report generation when the prompt contains "report" so the full
   * MRP + Report View + SSE pipeline can be exercised end-to-end without an API key.
   */
  private async runMockTurn(
    input: RunAgentTurnInput,
    model: string,
    reports: InlineReport[]
  ): Promise<RunAgentTurnResult> {
    if (/\breport\b/i.test(input.userText)) {
      input.onToolCall('create_report', 'running');
      const reportResult = await executeAgentTool(
        'create_report',
        {
          title: 'Ridgy Inline Report',
          markdown: [
            `# Summary for: ${input.userText.slice(0, 80)}`,
            '',
            `- **Model Tier:** \`${input.modelTier}\` (\`${model}\`)`,
            `- **History Window:** ${input.verbatimHistory.length} prior turns`,
            '',
            '## Next Actions',
            '1. Set `GEMINI_API_KEY` in `.env` for live Gemini 4 responses.',
            '2. Pin or save this MRP to keep the report handy.',
          ].join('\n'),
        },
        this.toolServices,
        {
          userId: input.userId,
          memoryConversationId: input.memoryConversationId,
          modelTier: input.modelTier,
          gmailSendEnabled: false,
          mandrelEnabled: false,
          mandrelDefaultProject: null,
          defaultTimezone: 'America/New_York',
          onReportCreated: (r) => {
            reports.push(r);
            input.onReportCreated(r);
          },
          escalateToNeon: async (p) => `Neon analysis: ${p}`,
          webSearch: async (q) => this.runWebSearch(q),
        }
      );
      void reportResult;
      input.onToolCall('create_report', 'done');
    }

    const imgSuffix =
      input.inlineImages && input.inlineImages.length > 0
        ? ` [Attached ${input.inlineImages.length} image(s): ${input.inlineImages.map((i) => i.filename).join(', ')}]`
        : '';

    const reply =
      input.modelTier === 'neon'
        ? `[Neon (${model}) — mock mode] Received: "${input.userText}"${imgSuffix}. Set GEMINI_API_KEY in .env for live Gemini 4 Neon responses.`
        : `[Hydrogen (${model}) — mock mode] Received: "${input.userText}"${imgSuffix}. Set GEMINI_API_KEY in .env for live Gemini 4 Hydrogen responses.`;

    // Stream in two chunks to exercise SSE delta handling
    const mid = Math.floor(reply.length / 2);
    input.onTextDelta(reply.slice(0, mid));
    input.onTextDelta(reply.slice(mid));

    return {
      assistantText: reply,
      reports,
      model,
      modelTier: input.modelTier,
    };
  }
}
