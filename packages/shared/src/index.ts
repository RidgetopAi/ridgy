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

export interface MrpAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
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
  attachments: MrpAttachment[];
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
  attachmentIds?: string[];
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

// === Slice 2: Todos, Reminders, Web Push & Web Search ===

export type TodoStatus = 'open' | 'done';
export type TodoPriority = 'low' | 'normal' | 'high';

export interface TodoItem {
  id: string;
  userId: string;
  title: string;
  notes: string | null;
  status: TodoStatus;
  priority: TodoPriority;
  domain: ThreadDomain;
  dueAt: string | null;
  remindAt: string | null;
  remindedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTodoRequest {
  title: string;
  notes?: string | null;
  priority?: TodoPriority;
  domain?: ThreadDomain;
  dueAt?: string | null;
  remindAt?: string | null;
}

export interface UpdateTodoRequest {
  title?: string;
  notes?: string | null;
  status?: TodoStatus;
  priority?: TodoPriority;
  domain?: ThreadDomain;
  dueAt?: string | null;
  remindAt?: string | null;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
}

export interface PushConfigResponse {
  enabled: boolean;
  publicKey: string | null;
  subscriptionCount: number;
}

export interface WebSearchSource {
  title: string;
  url: string;
}

export interface WebSearchResult {
  query: string;
  summary: string;
  sources: WebSearchSource[];
}

// === Slice 3: User Settings & Google Workspace (Multi-Account Calendar + Gmail) ===

export interface UserSettings {
  gmailSendEnabled: boolean;
  mandrelEnabled: boolean;
  mandrelDefaultProject: string | null;
  defaultTimezone: string;
  updatedAt: string;
}

export interface UpdateUserSettingsRequest {
  gmailSendEnabled?: boolean;
  mandrelEnabled?: boolean;
  mandrelDefaultProject?: string | null;
  defaultTimezone?: string;
}

export interface GoogleAccountSummary {
  id: string;
  email: string;
  label: string | null;
  isPrimary: boolean;
  scopes: string[];
  connectedAt: string;
  updatedAt: string;
}

export interface SystemConfigStatus {
  settings: UserSettings;
  models: {
    hydrogen: string;
    neon: string;
    stt: string;
    geminiConfigured: boolean;
  };
  memory: {
    embeddingModel: string;
    subqConfigured: boolean;
    consolidationInactivityMinutes: number;
  };
  push: {
    vapidConfigured: boolean;
    subscriptionCount: number;
  };
  google: {
    oauthConfigured: boolean;
    redirectUri: string;
    accounts: GoogleAccountSummary[];
  };
  docs: {
    documentCount: number;
  };
  mandrel: {
    configured: boolean;
    url: string | null;
    enabled: boolean;
    defaultProject: string | null;
  };
  storage: {
    backend: 'local' | 's3';
    bucket: string | null;
    endpoint: string | null;
  };
}

export interface CalendarEventItem {
  id: string;
  accountEmail: string;
  accountLabel: string | null;
  calendarId: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: string;
  end: string;
  allDay: boolean;
  htmlLink: string | null;
}

export interface GmailMessageSummary {
  id: string;
  threadId: string;
  accountEmail: string;
  accountLabel: string | null;
  subject: string;
  from: string;
  to: string;
  date: string;
  snippet: string;
  unread: boolean;
}

export interface GmailThreadDetail {
  threadId: string;
  accountEmail: string;
  subject: string;
  messages: Array<{
    id: string;
    from: string;
    to: string;
    date: string;
    bodyText: string;
  }>;
}

// === Slice 4: Docs / Files & Mandrel Bridge ===

export interface DocumentSummary {
  id: string;
  userId: string;
  filename: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  domain: ThreadDomain;
  charCount: number;
  chunkCount: number;
  hasOriginalFile: boolean;
  fileUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetail extends DocumentSummary {
  contentText: string;
}

export interface DocumentSearchHit {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  chunkIndex: number;
  content: string;
  score: number;
}
