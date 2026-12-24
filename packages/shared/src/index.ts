export type ThreadDomain = 'general' | 'dev' | 'work' | 'personal' | 'entertainment';

export const THREAD_DOMAINS: readonly ThreadDomain[] = [
  'general',
  'dev',
  'work',
  'personal',
  'entertainment',
] as const;

export type ModelTier = 'helium' | 'neon';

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
  authError: string | null;
  authErrorAt: string | null;
}

export interface GoogleAccountError {
  email: string;
  error: string;
}

export interface SystemConfigStatus {
  settings: UserSettings;
  models: {
    helium: string;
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

// === Territory Planner & Daily Scheduling Standard ===

export type PlannerSlotKey =
  | 'pop_in_1'
  | 'prep_1'
  | 'meeting_1'
  | 'lunch_admin'
  | 'pop_in_2'
  | 'prep_2'
  | 'meeting_2'
  | 'follow_through';

export interface PlannerSlotDefinition {
  key: PlannerSlotKey;
  label: string;
  shortLabel: string;
  timeLabel: string;
  defaultStartTime: string; // HH:MM (24h)
  defaultEndTime: string; // HH:MM (24h)
  kind: 'pop_in' | 'meeting' | 'buffer';
  requiresContactPrior: boolean;
  standardPurpose: string;
  quickPurposeChips: string[];
}

export const PLANNER_SLOTS: readonly PlannerSlotDefinition[] = [
  {
    key: 'pop_in_1',
    label: 'Pop-in #1 — ALWAYS CONTACT PRIOR',
    shortLabel: 'Pop-in #1',
    timeLabel: '8:00–8:45 AM',
    defaultStartTime: '08:00',
    defaultEndTime: '08:45',
    kind: 'pop_in',
    requiresContactPrior: true,
    standardPurpose:
      'Purposeful early visit: thank dealer/RSA for an order, ask for sundries, and identify immediate opportunities. Inspect displays and pricing, display maintenance, pull drops, pricing checks, or scheduling a future meeting.',
    quickPurposeChips: [
      'Thank for order',
      'Ask for sundries',
      'Inspect displays & pricing',
      'Display maintenance / pull drops',
      'Schedule future meeting',
    ],
  },
  {
    key: 'prep_1',
    label: 'Travel / preparation',
    shortLabel: 'Travel / Prep',
    timeLabel: '8:45–10:00 AM',
    defaultStartTime: '08:45',
    defaultEndTime: '10:00',
    kind: 'buffer',
    requiresContactPrior: false,
    standardPurpose:
      'Travel, review account data and meeting objectives, and handle essential communications.',
    quickPurposeChips: ['Review account data', 'Prep meeting objectives', 'Return calls / emails'],
  },
  {
    key: 'meeting_1',
    label: 'Scheduled Meeting #1',
    shortLabel: 'Meeting #1',
    timeLabel: '10:00 AM–12:00 PM',
    defaultStartTime: '10:00',
    defaultEndTime: '12:00',
    kind: 'meeting',
    requiresContactPrior: false,
    standardPurpose:
      'Protected two-hour meeting (7 FUNDAMENTALS): PK training, RSA demonstration, business review, and growth commitments. Review sales, growth opportunities, pricing, promotions, displays, training, and next steps.',
    quickPurposeChips: [
      'PK training',
      'RSA demonstration',
      'Business review & growth commitments',
      'Pricing & promotions review',
      'Display maintenance / pull drops',
      'Sundries opportunities',
    ],
  },
  {
    key: 'lunch_admin',
    label: 'Travel / lunch / administration',
    shortLabel: 'Lunch / Admin',
    timeLabel: '12:00–1:00 PM',
    defaultStartTime: '12:00',
    defaultEndTime: '13:00',
    kind: 'buffer',
    requiresContactPrior: false,
    standardPurpose:
      'Travel, lunch, required paperwork, CRM notes & ACTIVITIES, and preparation for the next stop.',
    quickPurposeChips: ['CRM notes & ACTIVITIES', 'Required paperwork', 'Prep afternoon stop'],
  },
  {
    key: 'pop_in_2',
    label: 'Pop-in #2 — ALWAYS CONTACT PRIOR',
    shortLabel: 'Pop-in #2',
    timeLabel: '1:00–1:45 PM',
    defaultStartTime: '13:00',
    defaultEndTime: '13:45',
    kind: 'pop_in',
    requiresContactPrior: true,
    standardPurpose:
      'Purposeful visit: thank dealer/RSA for an order, ask for sundries, and identify immediate opportunities. Inspect displays and pricing, display maintenance, pull drops, pricing checks, or scheduling a future meeting.',
    quickPurposeChips: [
      'Thank for order',
      'Ask for sundries',
      'Inspect displays & pricing',
      'Display maintenance / pull drops',
      'Schedule future meeting',
    ],
  },
  {
    key: 'prep_2',
    label: 'Travel / preparation',
    shortLabel: 'Travel / Prep',
    timeLabel: '1:45–2:30 PM',
    defaultStartTime: '13:45',
    defaultEndTime: '14:30',
    kind: 'buffer',
    requiresContactPrior: false,
    standardPurpose:
      'Travel to next account and prepare product information, samples, and meeting objectives. Required paperwork, CRM notes & ACTIVITIES, and preparation for the next stop.',
    quickPurposeChips: ['Prep samples & product info', 'CRM notes & ACTIVITIES', 'Review objectives'],
  },
  {
    key: 'meeting_2',
    label: 'Scheduled Meeting #2',
    shortLabel: 'Meeting #2',
    timeLabel: '2:30–4:30 PM',
    defaultStartTime: '14:30',
    defaultEndTime: '16:30',
    kind: 'meeting',
    requiresContactPrior: false,
    standardPurpose:
      'Protected two-hour meeting (7 FUNDAMENTALS): PK training, RSA demonstration, business review, and growth commitments. Review sales, growth opportunities, pricing, promotions, displays, training, and next steps.',
    quickPurposeChips: [
      'PK training',
      'RSA demonstration',
      'Business review & growth commitments',
      'Pricing & promotions review',
      'Display maintenance / pull drops',
      'Sundries opportunities',
    ],
  },
  {
    key: 'follow_through',
    label: 'Follow-through / next-day preparation',
    shortLabel: 'Follow-through',
    timeLabel: '4:30 PM onward',
    defaultStartTime: '16:30',
    defaultEndTime: '17:30',
    kind: 'buffer',
    requiresContactPrior: false,
    standardPurpose: 'Finish paperwork, CRM Notes and ACTIVITIES notes before leaving parking lot.',
    quickPurposeChips: [
      'Finish CRM & ACTIVITIES notes',
      'Contact tomorrow pop-ins',
      'Prep tomorrow samples',
    ],
  },
] as const;

export const PLANNER_SLOT_KEYS: readonly PlannerSlotKey[] = PLANNER_SLOTS.map((s) => s.key);

export interface AccountItem {
  id: string;
  userId: string;
  accountCode: string;
  name: string;
  dbaName: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  contactName: string | null;
  creditLine: number | null;
  notes: string | null;
  sourceDocumentId: string | null;
  lastVisitedAt: string | null;
  lastScheduledDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAccountRequest {
  accountCode?: string;
  name: string;
  dbaName?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  phone?: string | null;
  contactName?: string | null;
  creditLine?: number | null;
  notes?: string | null;
}

export interface PlannerBlockItem {
  id: string;
  userId: string;
  planDate: string; // YYYY-MM-DD
  slotKey: PlannerSlotKey;
  accountId: string | null;
  title: string;
  customStartTime: string | null;
  customEndTime: string | null;
  purpose: string | null;
  outcomeNotes: string | null;
  contactedPrior: boolean;
  completed: boolean;
  completedAt: string | null;
  googleEventId: string | null;
  googleEventLink: string | null;
  googleAccountEmail: string | null;
  createdAt: string;
  updatedAt: string;
  account: {
    id: string;
    accountCode: string;
    name: string;
    dbaName: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    phone: string | null;
    contactName: string | null;
    creditLine: number | null;
  } | null;
}

export interface UpsertPlannerBlockRequest {
  planDate: string; // YYYY-MM-DD
  slotKey: PlannerSlotKey;
  accountId?: string | null;
  title?: string;
  customStartTime?: string | null;
  customEndTime?: string | null;
  purpose?: string | null;
  outcomeNotes?: string | null;
  contactedPrior?: boolean;
  completed?: boolean;
  syncToCalendar?: boolean;
}

export interface UpdatePlannerBlockRequest {
  accountId?: string | null;
  title?: string;
  customStartTime?: string | null;
  customEndTime?: string | null;
  purpose?: string | null;
  outcomeNotes?: string | null;
  contactedPrior?: boolean;
  completed?: boolean;
  syncToCalendar?: boolean;
}

export interface MovePlannerBlockRequest {
  planDate: string;
  slotKey: PlannerSlotKey;
}

export interface SyncAccountsResponse {
  documentId: string;
  documentTitle: string;
  parsedCount: number;
  upsertedCount: number;
  accounts: AccountItem[];
}
