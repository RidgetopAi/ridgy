import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Bookmark,
  Brain,
  CheckSquare,
  FileText,
  LogOut,
  MessageSquare,
  Plus,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { THREAD_DOMAINS, type Thread, type ThreadDomain, type UserProfile } from '@ridgy/shared';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';

interface SidebarProps {
  user: UserProfile;
}

const DOMAIN_COLORS: Record<ThreadDomain, string> = {
  general: 'bg-slate-700 text-slate-200',
  dev: 'bg-sky-500/20 text-sky-300',
  work: 'bg-indigo-500/20 text-indigo-300',
  personal: 'bg-emerald-500/20 text-emerald-300',
  entertainment: 'bg-amber-500/20 text-amber-300',
};

export function Sidebar({ user }: SidebarProps) {
  const token = useUiStore((s) => s.token)!;
  const activeThreadId = useUiStore((s) => s.activeThreadId);
  const setActiveThreadId = useUiStore((s) => s.setActiveThreadId);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  const viewMode = useUiStore((s) => s.viewMode);
  const setViewMode = useUiStore((s) => s.setViewMode);
  const domainFilter = useUiStore((s) => s.domainFilter);
  const setDomainFilter = useUiStore((s) => s.setDomainFilter);
  const setMemoryDrawerOpen = useUiStore((s) => s.setMemoryDrawerOpen);
  const setToken = useUiStore((s) => s.setToken);
  const queryClient = useQueryClient();

  const threadsQuery = useQuery({
    queryKey: ['threads', domainFilter],
    queryFn: () =>
      api.listThreads(token, {
        archived: false,
        domain: domainFilter === 'all' ? undefined : domainFilter,
      }),
  });

  const createThreadMutation = useMutation({
    mutationFn: () =>
      api.createThread(token, {
        domain: domainFilter === 'all' ? 'general' : domainFilter,
      }),
    onSuccess: ({ thread }) => {
      void queryClient.invalidateQueries({ queryKey: ['threads'] });
      setActiveThreadId(thread.id);
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (thread: Thread) => api.updateThread(token, thread.id, { archived: true }),
    onSuccess: (_, thread) => {
      void queryClient.invalidateQueries({ queryKey: ['threads'] });
      if (activeThreadId === thread.id) setActiveThreadId(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (threadId: string) => api.deleteThread(token, threadId),
    onSuccess: (_, threadId) => {
      void queryClient.invalidateQueries({ queryKey: ['threads'] });
      if (activeThreadId === threadId) setActiveThreadId(null);
    },
  });

  async function handleLogout() {
    try {
      await api.logout(token);
    } catch {
      // ignore
    }
    queryClient.clear();
    setToken(null);
  }

  const threads = threadsQuery.data?.threads ?? [];

  const content = (
    <div className="flex h-full w-72 flex-col border-r border-slate-800/90 bg-slate-950 safe-top safe-bottom">
      {/* Brand + Close on mobile */}
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-indigo-500 text-slate-950">
            <Sparkles className="h-4 w-4" />
          </div>
          <span className="text-base font-semibold tracking-tight text-white">Ridgy</span>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white md:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Primary Actions */}
      <div className="space-y-2 p-3">
        <button
          type="button"
          onClick={() => createThreadMutation.mutate()}
          disabled={createThreadMutation.isPending}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          New Thread
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setViewMode(viewMode === 'todos' ? 'chat' : 'todos')}
            className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition ${
              viewMode === 'todos'
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <CheckSquare className="h-3.5 w-3.5" />
            Todos
          </button>

          <button
            type="button"
            onClick={() => setViewMode(viewMode === 'docs' ? 'chat' : 'docs')}
            className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition ${
              viewMode === 'docs'
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            Docs
          </button>

          <button
            type="button"
            onClick={() => setViewMode(viewMode === 'saved' ? 'chat' : 'saved')}
            className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-medium transition ${
              viewMode === 'saved'
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" />
            Saved
          </button>

          <button
            type="button"
            onClick={() => {
              setSidebarOpen(false);
              setMemoryDrawerOpen(true);
            }}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/70 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            <Brain className="h-3.5 w-3.5 text-sky-400" />
            Memory
          </button>
        </div>

        {/* Domain filter pills */}
        <div className="flex flex-wrap gap-1 pt-1">
          <button
            type="button"
            onClick={() => setDomainFilter('all')}
            className={`rounded-lg px-2 py-0.5 text-[11px] font-medium transition ${
              domainFilter === 'all'
                ? 'bg-slate-700 text-white'
                : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
            }`}
          >
            All
          </button>
          {THREAD_DOMAINS.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDomainFilter(d)}
              className={`rounded-lg px-2 py-0.5 text-[11px] font-medium capitalize transition ${
                domainFilter === d
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
              }`}
            >
              {d}
            </button>
          ))}
        </div>
      </div>

      {/* Thread List */}
      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {threads.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-slate-500">
            No threads yet. Start a new one above.
          </p>
        ) : (
          <ul className="space-y-1">
            {threads.map((thread) => {
              const active = viewMode === 'chat' && activeThreadId === thread.id;
              return (
                <li key={thread.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => setActiveThreadId(thread.id)}
                    className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition ${
                      active
                        ? 'bg-slate-800/90 text-white'
                        : 'text-slate-300 hover:bg-slate-900/80'
                    }`}
                  >
                    <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                    <div className="min-w-0 flex-1 pr-10">
                      <p className="truncate text-sm font-medium">{thread.title}</p>
                      <span
                        className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium capitalize ${
                          DOMAIN_COLORS[thread.domain]
                        }`}
                      >
                        {thread.domain}
                      </span>
                    </div>
                  </button>

                  <div className="absolute right-1.5 top-2 hidden items-center gap-0.5 group-hover:flex">
                    <button
                      type="button"
                      onClick={() => archiveMutation.mutate(thread)}
                      title="Archive thread"
                      className="rounded-md p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                    >
                      <Archive className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteMutation.mutate(thread.id)}
                      title="Delete thread"
                      className="rounded-md p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* User Footer */}
      <div className="flex items-center justify-between border-t border-slate-800/80 px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-slate-200">{user.displayName}</p>
          <p className="truncate text-[11px] text-slate-500">{user.email}</p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setViewMode(viewMode === 'settings' ? 'chat' : 'settings')}
            title="Settings & Connections"
            className={`rounded-lg p-1.5 transition ${
              viewMode === 'settings'
                ? 'bg-sky-500/20 text-sky-300'
                : 'text-slate-400 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden h-full shrink-0 md:block">{content}</aside>

      {/* Mobile slide-over drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex bg-black/60 backdrop-blur-xs md:hidden">
          {content}
          <button
            type="button"
            aria-label="Close sidebar"
            className="flex-1"
            onClick={() => setSidebarOpen(false)}
          />
        </div>
      )}
    </>
  );
}
