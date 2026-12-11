import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Loader2 } from 'lucide-react';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';
import { MrpCard } from './MrpCard';

export function SavedMrpsView() {
  const token = useUiStore((s) => s.token)!;
  const setActiveThreadId = useUiStore((s) => s.setActiveThreadId);
  const queryClient = useQueryClient();

  const savedQuery = useQuery({
    queryKey: ['saved-mrps'],
    queryFn: () => api.listSavedMrps(token),
  });

  const updateMrpMutation = useMutation({
    mutationFn: ({ id, saved, savedNote }: { id: string; saved?: boolean; savedNote?: string | null }) =>
      api.updateMrp(token, id, { saved, savedNote }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['saved-mrps'] });
      void queryClient.invalidateQueries({ queryKey: ['mrps'] });
    },
  });

  const items = savedQuery.data?.mrps ?? [];

  return (
    <div className="flex-1 overflow-y-auto px-3 py-5 sm:px-6">
      <div className="mx-auto w-full max-w-3xl space-y-4">
        <div className="flex items-center gap-2">
          <Bookmark className="h-5 w-5 text-amber-400" />
          <h2 className="text-base font-semibold text-white">Saved MRPs</h2>
        </div>

        {savedQuery.isLoading ? (
          <div className="flex justify-center py-12 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-8 text-center">
            <p className="text-sm text-slate-300">No saved MRPs yet.</p>
            <p className="mt-1 text-xs text-slate-500">
              Tap the bookmark icon on any Message-Response Pair to pin it here with optional notes.
            </p>
          </div>
        ) : (
          items.map((mrp) => (
            <MrpCard
              key={mrp.id}
              mrp={mrp}
              threadBadge={`${mrp.threadTitle} (${mrp.threadDomain})`}
              onOpenThread={() => setActiveThreadId(mrp.threadId)}
              onToggleSave={(m) => updateMrpMutation.mutate({ id: m.id, saved: !m.saved })}
              onSaveNote={(m, note) => updateMrpMutation.mutate({ id: m.id, savedNote: note })}
            />
          ))
        )}
      </div>
    </div>
  );
}
