export type ThreadDomain = 'general' | 'dev' | 'work' | 'personal' | 'entertainment';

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
  createdAt: string;
}

export type ChatStreamEvent =
  | { type: 'mrp_started'; mrpId: string; seq: number }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call'; name: string; status: 'running' | 'done' }
  | { type: 'report_created'; report: InlineReport }
  | { type: 'mrp_completed'; mrp: Mrp }
  | { type: 'error'; message: string };
