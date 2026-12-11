import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Cpu, Loader2, Send, Sparkles, Wrench } from 'lucide-react';
import type { InlineReport, ModelTier, Mrp } from '@ridgy/shared';
import { api, streamChatMessage } from '../../api/client';
import { useUiStore } from '../../state/uiStore';
import { MrpCard } from './MrpCard';
import { VoiceButton } from './VoiceButton';
import { InlineReportCard } from '../reports/InlineReportCard';

interface LiveTurnState {
  userText: string;
  assistantText: string;
  modelTier: ModelTier;
  reports: InlineReport[];
  activeTools: string[];
}

export function ChatView() {
  const token = useUiStore((s) => s.token)!;
  const activeThreadId = useUiStore((s) => s.activeThreadId);
  const setActiveThreadId = useUiStore((s) => s.setActiveThreadId);
  const modelTier = useUiStore((s) => s.modelTier);
  const setModelTier = useUiStore((s) => s.setModelTier);
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState<LiveTurnState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const mrpsQuery = useQuery({
    queryKey: ['mrps', activeThreadId],
    queryFn: () => api.listMrps(token, activeThreadId!),
    enabled: Boolean(activeThreadId),
  });

  const updateMrpMutation = useMutation({
    mutationFn: ({ id, saved, savedNote }: { id: string; saved?: boolean; savedNote?: string | null }) =>
      api.updateMrp(token, id, { saved, savedNote }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['mrps', activeThreadId] });
      void queryClient.invalidateQueries({ queryKey: ['saved-mrps'] });
    },
  });

  const mrps = mrpsQuery.data?.mrps ?? [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [mrps.length, streaming?.assistantText, streaming?.reports.length]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [draft]);

  async function handleSend() {
    const text = draft.trim();
    if (!text || streaming) return;
    setErrorMsg(null);

    let threadId = activeThreadId;
    if (!threadId) {
      try {
        const { thread } = await api.createThread(token, { domain: 'general' });
        threadId = thread.id;
        setActiveThreadId(thread.id);
        void queryClient.invalidateQueries({ queryKey: ['threads'] });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create thread');
        return;
      }
    }

    setDraft('');
    setStreaming({
      userText: text,
      assistantText: '',
      modelTier,
      reports: [],
      activeTools: [],
    });

    try {
      await streamChatMessage(token, threadId, text, modelTier, (ev) => {
        if (ev.type === 'text_delta') {
          setStreaming((prev) =>
            prev ? { ...prev, assistantText: prev.assistantText + ev.delta } : prev
          );
        } else if (ev.type === 'tool_call') {
          setStreaming((prev) => {
            if (!prev) return prev;
            const nextTools =
              ev.status === 'running'
                ? Array.from(new Set([...prev.activeTools, ev.name]))
                : prev.activeTools.filter((t) => t !== ev.name);
            return { ...prev, activeTools: nextTools };
          });
        } else if (ev.type === 'report_created') {
          setStreaming((prev) =>
            prev ? { ...prev, reports: [...prev.reports, ev.report] } : prev
          );
        } else if (ev.type === 'error') {
          setErrorMsg(ev.message);
        }
      });

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['mrps', threadId] }),
        queryClient.invalidateQueries({ queryKey: ['threads'] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] }),
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setStreaming(null);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* MRP Feed */}
      <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-6">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
          {!activeThreadId && !streaming ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400/20 to-indigo-500/20 text-sky-400 ring-1 ring-sky-500/30">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="text-lg font-semibold text-white">What can I help with?</h2>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                Start typing or tap the mic. Every turn is stored as a saveable MRP, Ridgy remembers
                context automatically via Passive Briefing + AutoSleep, and you can escalate to
                Neon anytime.
              </p>
            </div>
          ) : mrpsQuery.isLoading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (
            mrps.map((mrp: Mrp) => (
              <MrpCard
                key={mrp.id}
                mrp={mrp}
                onToggleSave={(m) => updateMrpMutation.mutate({ id: m.id, saved: !m.saved })}
                onSaveNote={(m, note) => updateMrpMutation.mutate({ id: m.id, savedNote: note })}
              />
            ))
          )}

          {/* Live streaming MRP */}
          {streaming && (
            <article className="rounded-2xl border border-sky-500/40 bg-slate-900/70">
              <div className="flex items-start justify-between gap-3 border-b border-slate-800/60 px-4 py-3">
                <p className="whitespace-pre-wrap text-sm font-medium text-slate-100">
                  {streaming.userText}
                </p>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {streaming.modelTier === 'neon' ? 'Neon' : 'Hydrogen'}
                </span>
              </div>
              <div className="px-4 py-3.5">
                {streaming.activeTools.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap gap-1.5">
                    {streaming.activeTools.map((tool) => (
                      <span
                        key={tool}
                        className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-medium text-indigo-300"
                      >
                        <Wrench className="h-3 w-3 animate-pulse" />
                        {tool}…
                      </span>
                    ))}
                  </div>
                )}

                {streaming.assistantText ? (
                  <div className="ridgy-md text-sm text-slate-200">
                    <Markdown remarkPlugins={[remarkGfm]}>{streaming.assistantText}</Markdown>
                  </div>
                ) : (
                  <p className="text-xs text-slate-400">Thinking…</p>
                )}

                {streaming.reports.map((report) => (
                  <InlineReportCard key={report.id} report={report} />
                ))}
              </div>
            </article>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-slate-800/80 bg-slate-950/95 px-3 py-3 safe-bottom sm:px-6 sm:py-4">
        <div className="mx-auto w-full max-w-3xl">
          {errorMsg && (
            <div className="mb-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* Hydrogen -> Neon escalation toggle */}
          <div className="mb-2 flex items-center justify-between">
            <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setModelTier('hydrogen')}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium transition ${
                  modelTier === 'hydrogen'
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                Hydrogen
              </button>
              <button
                type="button"
                onClick={() => setModelTier('neon')}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-medium transition ${
                  modelTier === 'neon'
                    ? 'bg-fuchsia-500/20 text-fuchsia-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Escalate to Neon
              </button>
            </div>

            <span className="hidden text-[11px] text-slate-500 sm:inline">
              Enter to send · Shift+Enter for newline
            </span>
          </div>

          <div className="flex items-end gap-2">
            <VoiceButton
              disabled={Boolean(streaming)}
              onTranscript={(t) => setDraft((prev) => (prev ? `${prev} ${t}` : t))}
              onError={(msg) => setErrorMsg(msg)}
            />

            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                modelTier === 'neon'
                  ? 'Ask Ridgy (Gemini Neon deep reasoning)…'
                  : 'Message Ridgy…'
              }
              disabled={Boolean(streaming)}
              className="max-h-[220px] min-h-[3.25rem] flex-1 resize-none overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-sm leading-relaxed text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none disabled:opacity-50 sm:min-h-[4.25rem]"
            />

            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={!draft.trim() || Boolean(streaming)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500 text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
              title="Send"
            >
              {streaming ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
