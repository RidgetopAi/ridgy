export type ThreadDomain = 'general' | 'dev' | 'work' | 'personal' | 'entertainment';

export const THREAD_DOMAINS: readonly ThreadDomain[] = [
  'general',
  'dev',
  'work',
  'personal',
  'entertainment',
] as const;

export type ModelTier = 'hydrogen' | 'neon';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface AuthSessionResponse {
  user: UserProfile;
  token: string;
  expiresAt: string;
}

export interface Thread {
  id: string;
  userId: string;
  title: string;
  domain: ThreadDomain;
  archived: boolean;
  summary: string | null;
  summaryThroughSeq: number;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
}

export interface InlineReport {
  id: string;
  title: string;
  markdown: string;
  createdAt: string;
}

/**
 * First-class Message-Response Pair (MRP).
 * Maps 1:1 to a UI block, save/pin action, and attached inline Report Views.
 */
export interface Mrp {
  id: string;
  threadId: string;
  seq: number;
  userText: string;
  assistantText: string;
  reports: InlineReport[];
  saved: boolean;
  savedNote: string | null;
  model: string | null;
  modelTier: ModelTier;
  createdAt: string;
}

export type ChatStreamEvent =
  | { type: 'mrp_started'; mrpId: string; seq: number; model: string; modelTier: ModelTier }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call'; name: string; status: 'running' | 'done'; detail?: string }
  | { type: 'report_created'; report: InlineReport }
  | { type: 'mrp_completed'; mrp: Mrp; compacted?: boolean }
  | { type: 'error'; message: string };

export interface CreateThreadRequest {
  title?: string;
  domain?: ThreadDomain;
}

export interface UpdateThreadRequest {
  title?: string;
  domain?: ThreadDomain;
  archived?: boolean;
}

export interface SendMessageRequest {
  text: string;
  modelTier?: ModelTier;
}

export interface UpdateMrpRequest {
  saved?: boolean;
  savedNote?: string | null;
}

export interface TranscribeResponse {
  text: string;
  model: string;
  durationMs: number;
}

export interface MemoryBriefingResponse {
  text: string;
  tokenEstimate: number;
  counts: {
    active: number;
    upcoming: number;
    identity: number;
    entities: number;
  };
}
