import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, RefreshCw, X } from 'lucide-react';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';

export function MemoryDrawer() {
  const token = useUiStore((s) => s.token);
  const open = useUiStore((s) => s.memoryDrawerOpen);
  const setOpen = useUiStore((s) => s.setMemoryDrawerOpen);
  const activeThreadId = useUiStore((s) => s.activeThreadId);
  const queryClient = useQueryClient();

  const briefingQuery = useQuery({
    queryKey: ['memory-briefing'],
    queryFn: () => api.getMemoryBriefing(token!),
    enabled: Boolean(token && open),
  });

  const consolidateMutation = useMutation({
    mutationFn: () => api.consolidateThread(token!, activeThreadId!),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['memory-briefing'] });
    },
  });

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-md flex-col border-l border-slate-800 bg-slate-950 safe-top safe-bottom">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3.5">
          <div className="flex items-center gap-2">
            <Brain className="h-5 w-5 text-sky-400" />
            <h2 className="text-sm font-semibold text-white">Ridgy Memory Briefing</h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {briefingQuery.isLoading ? (
            <p className="text-sm text-slate-400">Loading Passive Briefing…</p>
          ) : briefingQuery.error ? (
            <p className="text-sm text-rose-400">Failed to load memory briefing.</p>
          ) : (
            <>
              <div className="mb-4 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-2.5">
                  <div className="text-lg font-semibold text-white">
                    {briefingQuery.data?.counts.identity ?? 0}
                  </div>
                  <div className="text-[11px] text-slate-400">Core</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-2.5">
                  <div className="text-lg font-semibold text-white">
                    {briefingQuery.data?.counts.active ?? 0}
                  </div>
                  <div className="text-[11px] text-slate-400">Active</div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-2.5">
                  <div className="text-lg font-semibold text-white">
                    {briefingQuery.data?.counts.upcoming ?? 0}
                  </div>
                  <div className="text-[11px] text-slate-400">Upcoming</div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Injected Passive Briefing (~{briefingQuery.data?.tokenEstimate ?? 0} tokens)
                </p>
                <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-200">
                  {briefingQuery.data?.text?.trim() ||
                    'No memories consolidated yet. Chat with Ridgy and AutoSleep will extract memories automatically after 15 minutes of inactivity (or trigger manual consolidation below).'}
                </pre>
              </div>
            </>
          )}
        </div>

        {activeThreadId && (
          <div className="border-t border-slate-800 p-4">
            <button
              type="button"
              disabled={consolidateMutation.isPending}
              onClick={() => consolidateMutation.mutate()}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/15 py-2.5 text-xs font-semibold text-sky-300 transition hover:bg-sky-500/25 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${consolidateMutation.isPending ? 'animate-spin' : ''}`}
              />
              {consolidateMutation.isPending
                ? 'Consolidating thread…'
                : 'Consolidate Active Thread Now'}
            </button>
            {consolidateMutation.error && (
              <p className="mt-2 text-center text-xs text-rose-400">
                {consolidateMutation.error instanceof Error
                  ? consolidateMutation.error.message
                  : 'Consolidation failed'}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
