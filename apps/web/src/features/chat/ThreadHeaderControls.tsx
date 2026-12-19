import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Pencil, X } from 'lucide-react';
import { THREAD_DOMAINS, type Thread, type ThreadDomain } from '@ridgy/shared';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';

export const THREAD_DOMAIN_COLORS: Record<ThreadDomain, string> = {
  general: 'bg-slate-700 text-slate-200',
  dev: 'bg-sky-500/20 text-sky-300',
  work: 'bg-indigo-500/20 text-indigo-300',
  personal: 'bg-emerald-500/20 text-emerald-300',
  entertainment: 'bg-amber-500/20 text-amber-300',
};

interface ThreadHeaderControlsProps {
  thread: Thread;
}

export function ThreadHeaderControls({ thread }: ThreadHeaderControlsProps) {
  const token = useUiStore((s) => s.token)!;
  const queryClient = useQueryClient();

  const [isEditing, setIsEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(thread.title);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setIsEditing(false);
    setDraftTitle(thread.title);
  }, [thread.id, thread.title]);

  useEffect(() => {
    if (isEditing) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isEditing]);

  const updateMutation = useMutation({
    mutationFn: (patch: { title?: string; domain?: ThreadDomain }) =>
      api.updateThread(token, thread.id, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['threads'] });
      setIsEditing(false);
    },
  });

  function startEditing() {
    setDraftTitle(thread.title);
    setIsEditing(true);
  }

  function cancelEditing() {
    setDraftTitle(thread.title);
    setIsEditing(false);
  }

  function commitRename(e?: FormEvent) {
    e?.preventDefault();
    const trimmed = draftTitle.trim();
    if (!trimmed || trimmed === thread.title) {
      cancelEditing();
      return;
    }
    updateMutation.mutate({ title: trimmed });
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelEditing();
    }
  }

  if (isEditing) {
    return (
      <form onSubmit={commitRename} className="flex min-w-0 flex-1 items-center gap-1.5">
        <input
          ref={inputRef}
          type="text"
          value={draftTitle}
          maxLength={120}
          onChange={(e) => setDraftTitle(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={updateMutation.isPending}
          placeholder="Name this thread…"
          aria-label="Thread name"
          className="min-w-0 flex-1 max-w-xs rounded-lg border border-sky-500/60 bg-slate-900 px-2.5 py-1 text-sm font-medium text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none sm:max-w-sm"
        />
        <button
          type="submit"
          disabled={updateMutation.isPending || !draftTitle.trim()}
          title="Save name"
          aria-label="Save thread name"
          className="rounded-lg bg-sky-500/20 p-1.5 text-sky-300 transition hover:bg-sky-500/30 disabled:opacity-40"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={cancelEditing}
          disabled={updateMutation.isPending}
          title="Cancel"
          aria-label="Cancel renaming"
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </form>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={startEditing}
        title="Click to rename thread"
        className="group flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left transition hover:bg-slate-800/80"
      >
        <h1 className="truncate text-sm font-semibold text-white max-w-[140px] sm:max-w-[260px] md:max-w-[380px]">
          {thread.title}
        </h1>
        <Pencil className="h-3 w-3 shrink-0 text-slate-500 transition group-hover:text-sky-300" />
      </button>

      <select
        value={thread.domain}
        onChange={(e) => updateMutation.mutate({ domain: e.target.value as ThreadDomain })}
        disabled={updateMutation.isPending}
        aria-label="Thread domain"
        title="Change thread category"
        className={`cursor-pointer rounded-md border border-transparent px-1.5 py-0.5 text-[11px] font-medium capitalize focus:border-sky-400 focus:outline-none ${
          THREAD_DOMAIN_COLORS[thread.domain]
        }`}
      >
        {THREAD_DOMAINS.map((d) => (
          <option key={d} value={d} className="bg-slate-900 text-slate-100">
            {d}
          </option>
        ))}
      </select>
    </div>
  );
}
