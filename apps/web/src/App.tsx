import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Brain, Loader2, Menu } from 'lucide-react';
import { api, ApiError } from './api/client';
import { useUiStore } from './state/uiStore';
import { AuthScreen } from './features/auth/AuthScreen';
import { Sidebar } from './features/sidebar/Sidebar';
import { ChatView } from './features/chat/ChatView';
import { ThreadHeaderControls } from './features/chat/ThreadHeaderControls';
import { SavedMrpsView } from './features/chat/SavedMrpsView';
import { TodosView } from './features/todos/TodosView';
import { DocsView } from './features/docs/DocsView';
import { PlannerView } from './features/planner/PlannerView';
import { SettingsView } from './features/settings/SettingsView';
import { MemoryDrawer } from './features/memory/MemoryDrawer';
import { FullscreenReportModal } from './features/reports/InlineReportCard';

export function App() {
  const token = useUiStore((s) => s.token);
  const setToken = useUiStore((s) => s.setToken);
  const activeThreadId = useUiStore((s) => s.activeThreadId);
  const viewMode = useUiStore((s) => s.viewMode);
  const setViewMode = useUiStore((s) => s.setViewMode);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  const setMemoryDrawerOpen = useUiStore((s) => s.setMemoryDrawerOpen);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    if (view === 'settings') {
      setViewMode('settings');
    } else if (view === 'planner') {
      setViewMode('planner');
    }
  }, [setViewMode]);

  const meQuery = useQuery({
    queryKey: ['me', token],
    queryFn: () => api.me(token!),
    enabled: Boolean(token),
    retry: false,
  });

  const threadsQuery = useQuery({
    queryKey: ['threads'],
    queryFn: () => api.listThreads(token!, { archived: false }),
    enabled: Boolean(token && meQuery.data?.user),
  });

  const activeThread =
    activeThreadId && threadsQuery.data?.threads
      ? threadsQuery.data.threads.find((t) => t.id === activeThreadId) ?? null
      : null;

  useEffect(() => {
    if (meQuery.error instanceof ApiError && meQuery.error.status === 401) {
      setToken(null);
    }
  }, [meQuery.error, setToken]);

  if (!token) {
    return <AuthScreen />;
  }

  if (meQuery.isLoading) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  if (!meQuery.data?.user) {
    return <AuthScreen />;
  }

  return (
    <>
      <div className="ridgy-no-print flex h-full w-full overflow-hidden bg-slate-950 text-slate-100">
        <Sidebar user={meQuery.data.user} />

        <main className="flex min-w-0 flex-1 flex-col">
          {/* Top Mobile/Compact Header */}
          <header className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/90 px-3 py-2.5 safe-top md:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="shrink-0 rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 md:hidden"
                aria-label="Open threads"
              >
                <Menu className="h-5 w-5" />
              </button>
              {viewMode === 'chat' && activeThread ? (
                <ThreadHeaderControls thread={activeThread} />
              ) : (
                <h1 className="truncate text-sm font-semibold text-white">
                  {viewMode === 'planner'
                    ? 'Planner'
                    : viewMode === 'saved'
                      ? 'Saved MRPs'
                      : viewMode === 'todos'
                        ? 'Todos & Reminders'
                        : viewMode === 'docs'
                          ? 'Docs & Files'
                          : viewMode === 'settings'
                            ? 'Settings & Connections'
                            : 'Ridgy'}
                </h1>
              )}
            </div>

            <button
              type="button"
              onClick={() => setMemoryDrawerOpen(true)}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
            >
              <Brain className="h-3.5 w-3.5 text-sky-400" />
              <span className="hidden sm:inline">Memory Briefing</span>
            </button>
          </header>

          {viewMode === 'planner' ? (
            <PlannerView />
          ) : viewMode === 'saved' ? (
            <SavedMrpsView />
          ) : viewMode === 'todos' ? (
            <TodosView />
          ) : viewMode === 'docs' ? (
            <DocsView />
          ) : viewMode === 'settings' ? (
            <SettingsView />
          ) : (
            <ChatView />
          )}
        </main>

        <MemoryDrawer />
      </div>

      <FullscreenReportModal />
    </>
  );
}
