import { create } from 'zustand';
import type { InlineReport, ModelTier, ThreadDomain } from '@ridgy/shared';

const TOKEN_STORAGE_KEY = 'ridgy_auth_token';

function readStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

interface UiState {
  token: string | null;
  activeThreadId: string | null;
  sidebarOpen: boolean;
  viewMode: 'chat' | 'saved' | 'todos' | 'docs' | 'settings';
  domainFilter: ThreadDomain | 'all';
  modelTier: ModelTier;
  memoryDrawerOpen: boolean;
  fullscreenReport: InlineReport | null;

  setToken: (token: string | null) => void;
  setActiveThreadId: (id: string | null) => void;
  setSidebarOpen: (open: boolean) => void;
  setViewMode: (mode: 'chat' | 'saved' | 'todos' | 'docs' | 'settings') => void;
  setDomainFilter: (domain: ThreadDomain | 'all') => void;
  setModelTier: (tier: ModelTier) => void;
  setMemoryDrawerOpen: (open: boolean) => void;
  setFullscreenReport: (report: InlineReport | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  token: readStoredToken(),
  activeThreadId: null,
  sidebarOpen: false,
  viewMode: 'chat',
  domainFilter: 'all',
  modelTier: 'hydrogen',
  memoryDrawerOpen: false,
  fullscreenReport: null,

  setToken: (token) => {
    try {
      if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
      else localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // ignore storage quota errors
    }
    set({ token, activeThreadId: token ? undefined : null });
  },
  setActiveThreadId: (activeThreadId) => set({ activeThreadId, viewMode: 'chat', sidebarOpen: false }),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setViewMode: (viewMode) => set({ viewMode, sidebarOpen: false }),
  setDomainFilter: (domainFilter) => set({ domainFilter }),
  setModelTier: (modelTier) => set({ modelTier }),
  setMemoryDrawerOpen: (memoryDrawerOpen) => set({ memoryDrawerOpen }),
  setFullscreenReport: (fullscreenReport) => set({ fullscreenReport }),
}));
