import { create } from 'zustand';
import type { InlineReport, ModelTier, ThreadDomain } from '@ridgy/shared';

const TOKEN_STORAGE_KEY = 'ridgy_auth_token';
const TEXT_SCALE_STORAGE_KEY = 'ridgy_text_scale';

export type TextScale = 'normal' | 'large' | 'xl';

export const TEXT_SCALE_PX: Record<TextScale, number> = {
  normal: 16,
  large: 18,
  xl: 20,
};

function readStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function readStoredTextScale(): TextScale {
  try {
    const raw = localStorage.getItem(TEXT_SCALE_STORAGE_KEY);
    if (raw === 'normal' || raw === 'large' || raw === 'xl') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'normal';
}

export function applyTextScale(scale: TextScale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.style.fontSize = `${TEXT_SCALE_PX[scale]}px`;
  }
}

const initialTextScale = readStoredTextScale();
applyTextScale(initialTextScale);

interface UiState {
  token: string | null;
  activeThreadId: string | null;
  sidebarOpen: boolean;
  viewMode: 'chat' | 'planner' | 'saved' | 'todos' | 'docs' | 'settings';
  domainFilter: ThreadDomain | 'all';
  modelTier: ModelTier;
  memoryDrawerOpen: boolean;
  fullscreenReport: InlineReport | null;
  textScale: TextScale;

  setToken: (token: string | null) => void;
  setActiveThreadId: (id: string | null) => void;
  setSidebarOpen: (open: boolean) => void;
  setViewMode: (mode: 'chat' | 'planner' | 'saved' | 'todos' | 'docs' | 'settings') => void;
  setDomainFilter: (domain: ThreadDomain | 'all') => void;
  setModelTier: (tier: ModelTier) => void;
  setMemoryDrawerOpen: (open: boolean) => void;
  setFullscreenReport: (report: InlineReport | null) => void;
  setTextScale: (scale: TextScale) => void;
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
  textScale: initialTextScale,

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
  setTextScale: (textScale) => {
    try {
      localStorage.setItem(TEXT_SCALE_STORAGE_KEY, textScale);
    } catch {
      // ignore storage quota errors
    }
    applyTextScale(textScale);
    set({ textScale });
  },
}));
