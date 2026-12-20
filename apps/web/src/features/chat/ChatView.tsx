import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Cpu, ImagePlus, Loader2, Send, Sparkles, Tag, Wrench, X } from 'lucide-react';
import {
  THREAD_DOMAINS,
  type InlineReport,
  type ModelTier,
  type Mrp,
  type MrpAttachment,
  type ThreadDomain,
} from '@ridgy/shared';
import { api, streamChatMessage } from '../../api/client';
import { useUiStore } from '../../state/uiStore';
import { MrpCard } from './MrpCard';
import { VoiceButton } from './VoiceButton';
import { InlineReportCard } from '../reports/InlineReportCard';
import { THREAD_DOMAIN_COLORS } from './ThreadHeaderControls';

interface LiveTurnState {
  userText: string;
  assistantText: string;
  modelTier: ModelTier;
  attachments: MrpAttachment[];
  reports: InlineReport[];
  activeTools: string[];
}

export function ChatView() {
  const token = useUiStore((s) => s.token)!;
  const activeThreadId = useUiStore((s) => s.activeThreadId);
  const setActiveThreadId = useUiStore((s) => s.setActiveThreadId);
  const domainFilter = useUiStore((s) => s.domainFilter);
  const modelTier = useUiStore((s) => s.modelTier);
  const setModelTier = useUiStore((s) => s.setModelTier);
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState('');
  const [quickTitle, setQuickTitle] = useState('');
  const [quickTitleSaved, setQuickTitleSaved] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<MrpAttachment[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [streaming, setStreaming] = useState<LiveTurnState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const threadsQuery = useQuery({
    queryKey: ['threads'],
    queryFn: () => api.listThreads(token, { archived: false }),
  });

  const activeThread =
    activeThreadId && threadsQuery.data?.threads
      ? threadsQuery.data.threads.find((t) => t.id === activeThreadId) ?? null
      : null;

  useEffect(() => {
    setQuickTitle(
      activeThread && activeThread.title !== 'New Thread' ? activeThread.title : ''
    );
    setQuickTitleSaved(false);
  }, [activeThread?.id, activeThread?.title]);

  const mrpsQuery = useQuery({
    queryKey: ['mrps', activeThreadId],
    queryFn: () => api.listMrps(token, activeThreadId!),
    enabled: Boolean(activeThreadId),
  });

  const updateThreadMutation = useMutation({
    mutationFn: ({
      threadId,
      title,
      domain,
    }: {
      threadId: string;
      title?: string;
      domain?: ThreadDomain;
    }) => api.updateThread(token, threadId, { title, domain }),
    onSuccess: (_, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['threads'] });
      if (vars.title) setQuickTitleSaved(true);
    },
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

  function handleQuickTitleSave(e?: FormEvent) {
    e?.preventDefault();
    if (!activeThread) return;
    const trimmed = quickTitle.trim();
    if (!trimmed || trimmed === activeThread.title) return;
    updateThreadMutation.mutate({ threadId: activeThread.id, title: trimmed });
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [mrps.length, streaming?.assistantText, streaming?.reports.length]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [draft]);

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files).filter((f) => f.size > 0);
    if (list.length === 0) return;

    const remainingSlots = Math.max(0, 6 - pendingAttachments.length);
    const toUpload = list.slice(0, remainingSlots);
    if (toUpload.length === 0) {
      setErrorMsg('Maximum 6 images per message.');
      return;
    }

    setErrorMsg(null);
    setUploadingCount((c) => c + toUpload.length);

    for (const file of toUpload) {
      try {
        const { attachment } = await api.uploadAttachment(token, file);
        setPendingAttachments((prev) => [...prev, attachment]);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Failed to upload ${file.name}`);
      } finally {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files) {
      void uploadFiles(e.target.files);
    }
    e.target.value = '';
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void uploadFiles(imageFiles);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDraggingOver(false);
    if (e.dataTransfer?.files?.length) {
      void uploadFiles(e.dataTransfer.files);
    }
  }

  async function handleRemovePending(att: MrpAttachment) {
    setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id));
    try {
      await api.deleteAttachment(token, att.id);
    } catch {
      // Ignore cleanup errors
    }
  }

  async function handleSend() {
    const text = draft.trim();
    if ((!text && pendingAttachments.length === 0) || streaming || uploadingCount > 0) return;
    setErrorMsg(null);

    let threadId = activeThreadId;
    const trimmedQuickTitle = quickTitle.trim();
    if (!threadId) {
      try {
        const { thread } = await api.createThread(token, {
          domain: domainFilter === 'all' ? 'general' : domainFilter,
          ...(trimmedQuickTitle ? { title: trimmedQuickTitle } : {}),
        });
        threadId = thread.id;
        setActiveThreadId(thread.id);
        void queryClient.invalidateQueries({ queryKey: ['threads'] });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create thread');
        return;
      }
    } else if (
      activeThread &&
      mrps.length === 0 &&
      trimmedQuickTitle &&
      trimmedQuickTitle !== activeThread.title
    ) {
      try {
        await api.updateThread(token, threadId, { title: trimmedQuickTitle });
        void queryClient.invalidateQueries({ queryKey: ['threads'] });
      } catch {
        // Non-blocking: still proceed with sending the message
      }
    }

    const attachmentsToSend = pendingAttachments;
    const attachmentIds = attachmentsToSend.map((a) => a.id);
    const displayUserText = text || 'Analyze the attached image(s).';

    setDraft('');
    setPendingAttachments([]);
    requestAnimationFrame(() => textareaRef.current?.focus());
    setStreaming({
      userText: displayUserText,
      assistantText: '',
      modelTier,
      attachments: attachmentsToSend,
      reports: [],
      activeTools: [],
    });

    try {
      await streamChatMessage(
        token,
        threadId,
        text,
        modelTier,
        (ev) => {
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
        },
        undefined,
        attachmentIds
      );

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['mrps', threadId] }),
        queryClient.invalidateQueries({ queryKey: ['threads'] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] }),
        queryClient.invalidateQueries({ queryKey: ['planner-blocks'] }),
        queryClient.invalidateQueries({ queryKey: ['planner-accounts'] }),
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
          ) : mrps.length === 0 && !streaming && activeThread ? (
            <div className="flex flex-col items-center justify-center py-14 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400/20 to-indigo-500/20 text-sky-400 ring-1 ring-sky-500/30">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="text-lg font-semibold text-white">
                {activeThread.title === 'New Thread' ? 'New Thread' : activeThread.title}
              </h2>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-400">
                Give this thread a name to keep work separated, or just start typing to auto-title
                from your first message.
              </p>

              <div className="mt-5 w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 text-left">
                <form onSubmit={handleQuickTitleSave} className="flex items-center gap-2">
                  <Tag className="h-4 w-4 shrink-0 text-slate-500" />
                  <input
                    type="text"
                    value={quickTitle}
                    maxLength={120}
                    onChange={(e) => {
                      setQuickTitle(e.target.value);
                      setQuickTitleSaved(false);
                    }}
                    placeholder="Thread name (e.g., Day Job — Q4 Accounts)"
                    aria-label="Optional thread name"
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={
                      updateThreadMutation.isPending ||
                      !quickTitle.trim() ||
                      quickTitle.trim() === activeThread.title
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1.5 text-xs font-medium text-sky-300 transition hover:bg-sky-500/30 disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {quickTitleSaved ? 'Saved' : 'Save'}
                  </button>
                </form>

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] text-slate-500">Category:</span>
                  {THREAD_DOMAINS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() =>
                        updateThreadMutation.mutate({ threadId: activeThread.id, domain: d })
                      }
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium capitalize transition ${
                        activeThread.domain === d
                          ? `${THREAD_DOMAIN_COLORS[d]} ring-1 ring-sky-400/60`
                          : 'bg-slate-800/70 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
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
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-slate-100">
                    {streaming.userText}
                  </p>
                  {streaming.attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {streaming.attachments.map((att) => (
                        <img
                          key={att.id}
                          src={att.url}
                          alt={att.filename}
                          className="h-20 w-20 rounded-xl border border-slate-700/80 object-cover"
                        />
                      ))}
                    </div>
                  )}
                </div>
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
                  <div className="ridgy-md text-base text-slate-200">
                    <Markdown remarkPlugins={[remarkGfm]}>{streaming.assistantText}</Markdown>
                  </div>
                ) : (
                  <p className="text-sm text-slate-400">Thinking…</p>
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
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingOver(true);
        }}
        onDragLeave={() => setIsDraggingOver(false)}
        onDrop={handleDrop}
        className={`shrink-0 border-t px-3 py-3 safe-bottom transition sm:px-6 sm:py-4 ${
          isDraggingOver
            ? 'border-sky-400 bg-sky-950/30'
            : 'border-slate-800/80 bg-slate-950/95'
        }`}
      >
        <div className="mx-auto w-full max-w-3xl">
          {errorMsg && (
            <div className="mb-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* Pending Image Attachments Strip */}
          {(pendingAttachments.length > 0 || uploadingCount > 0) && (
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              {pendingAttachments.map((att) => (
                <div
                  key={att.id}
                  className="group relative overflow-hidden rounded-xl border border-slate-700 bg-slate-900"
                >
                  <img
                    src={att.url}
                    alt={att.filename}
                    className="h-16 w-16 object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => void handleRemovePending(att)}
                    className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-slate-950/85 text-slate-200 transition hover:bg-rose-500 hover:text-white"
                    title="Remove image"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {uploadingCount > 0 && (
                <div className="flex h-16 w-16 flex-col items-center justify-center rounded-xl border border-dashed border-sky-500/50 bg-sky-500/10 text-[10px] text-sky-300">
                  <Loader2 className="mb-1 h-4 w-4 animate-spin" />
                  Uploading
                </div>
              )}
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
              Enter to send · Paste or drop photos
            </span>
          </div>

          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.heic,.heif"
              multiple
              onChange={handleFileChange}
              className="hidden"
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={Boolean(streaming) || pendingAttachments.length >= 6}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-300 transition hover:border-sky-400 hover:text-sky-300 disabled:opacity-40"
              title="Attach photo or camera image"
            >
              <ImagePlus className="h-4 w-4" />
            </button>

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
              onPaste={handlePaste}
              placeholder={
                pendingAttachments.length > 0
                  ? 'Add a note about the photo(s), or press Send…'
                  : modelTier === 'neon'
                    ? 'Ask Ridgy (Gemini Neon deep reasoning)…'
                    : 'Message Ridgy…'
              }
              className="max-h-[220px] min-h-[3.25rem] flex-1 resize-none overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-base leading-relaxed text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none disabled:opacity-50 sm:min-h-[4.25rem]"
            />

            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={
                (!draft.trim() && pendingAttachments.length === 0) ||
                Boolean(streaming) ||
                uploadingCount > 0
              }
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
