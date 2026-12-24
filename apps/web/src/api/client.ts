import type {
  AccountItem,
  AuthSessionResponse,
  CalendarEventItem,
  ChatStreamEvent,
  CreateAccountRequest,
  CreateThreadRequest,
  CreateTodoRequest,
  DocumentDetail,
  DocumentSearchHit,
  DocumentSummary,
  GmailMessageSummary,
  GoogleAccountError,
  GoogleAccountSummary,
  MemoryBriefingResponse,
  ModelTier,
  MovePlannerBlockRequest,
  Mrp,
  MrpAttachment,
  PlannerBlockItem,
  PushConfigResponse,
  PushSubscriptionPayload,
  SyncAccountsResponse,
  SystemConfigStatus,
  Thread,
  ThreadDomain,
  TodoItem,
  TodoStatus,
  TranscribeResponse,
  UpdateMrpRequest,
  UpdatePlannerBlockRequest,
  UpdateThreadRequest,
  UpdateTodoRequest,
  UpdateUserSettingsRequest,
  UpsertPlannerBlockRequest,
  UserProfile,
} from '@ridgy/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function apiFetch<T>(
  path: string,
  token: string | null,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, { ...init, headers });
  if (res.status === 204) {
    return undefined as T;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

export const api = {
  register: (email: string, password: string, displayName: string) =>
    apiFetch<AuthSessionResponse>('/api/auth/register', null, {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName }),
    }),

  login: (email: string, password: string) =>
    apiFetch<AuthSessionResponse>('/api/auth/login', null, {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: (token: string) =>
    apiFetch<void>('/api/auth/logout', token, { method: 'POST' }),

  me: (token: string) =>
    apiFetch<{ user: UserProfile }>('/api/auth/me', token),

  listThreads: (token: string, opts?: { archived?: boolean; domain?: ThreadDomain }) => {
    const params = new URLSearchParams();
    if (opts?.archived !== undefined) params.set('archived', String(opts.archived));
    if (opts?.domain) params.set('domain', opts.domain);
    const qs = params.toString();
    return apiFetch<{ threads: Thread[] }>(`/api/threads${qs ? `?${qs}` : ''}`, token);
  },

  createThread: (token: string, body: CreateThreadRequest = {}) =>
    apiFetch<{ thread: Thread }>('/api/threads', token, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateThread: (token: string, threadId: string, body: UpdateThreadRequest) =>
    apiFetch<{ thread: Thread }>(`/api/threads/${threadId}`, token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteThread: (token: string, threadId: string) =>
    apiFetch<void>(`/api/threads/${threadId}`, token, { method: 'DELETE' }),

  listMrps: (token: string, threadId: string) =>
    apiFetch<{ mrps: Mrp[] }>(`/api/threads/${threadId}/mrps`, token),

  listSavedMrps: (token: string) =>
    apiFetch<{ mrps: Array<Mrp & { threadTitle: string; threadDomain: ThreadDomain }> }>(
      '/api/mrps/saved',
      token
    ),

  updateMrp: (token: string, mrpId: string, body: UpdateMrpRequest) =>
    apiFetch<{ mrp: Mrp }>(`/api/mrps/${mrpId}`, token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  getMemoryBriefing: (token: string) =>
    apiFetch<MemoryBriefingResponse>('/api/memory/briefing', token),

  consolidateThread: (token: string, threadId: string) =>
    apiFetch<Record<string, unknown>>(`/api/threads/${threadId}/consolidate`, token, {
      method: 'POST',
    }),

  transcribeAudio: (token: string, blob: Blob, filename: string) => {
    const form = new FormData();
    form.append('file', blob, filename);
    return apiFetch<TranscribeResponse>('/api/voice/transcribe', token, {
      method: 'POST',
      body: form,
    });
  },

  // Slice 2: Todos, Reminders & Web Push
  listTodos: (token: string, opts?: { status?: TodoStatus; domain?: ThreadDomain }) => {
    const params = new URLSearchParams();
    if (opts?.status) params.set('status', opts.status);
    if (opts?.domain) params.set('domain', opts.domain);
    const qs = params.toString();
    return apiFetch<{ todos: TodoItem[] }>(`/api/todos${qs ? `?${qs}` : ''}`, token);
  },

  createTodo: (token: string, body: CreateTodoRequest) =>
    apiFetch<{ todo: TodoItem }>('/api/todos', token, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateTodo: (token: string, todoId: string, body: UpdateTodoRequest) =>
    apiFetch<{ todo: TodoItem }>(`/api/todos/${todoId}`, token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteTodo: (token: string, todoId: string) =>
    apiFetch<void>(`/api/todos/${todoId}`, token, { method: 'DELETE' }),

  getPushConfig: (token: string) =>
    apiFetch<PushConfigResponse>('/api/push/config', token),

  subscribePush: (token: string, body: PushSubscriptionPayload) =>
    apiFetch<{ ok: boolean }>('/api/push/subscribe', token, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  sendTestPush: (token: string) =>
    apiFetch<{ sent: number; failed: number; errors?: string[] }>('/api/push/test', token, {
      method: 'POST',
    }),

  // Slice 3: Settings & Multi-Account Google Workspace
  getSettings: (token: string) =>
    apiFetch<SystemConfigStatus>('/api/settings', token),

  updateSettings: (token: string, body: UpdateUserSettingsRequest) =>
    apiFetch<SystemConfigStatus>('/api/settings', token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  createGoogleAuthUrl: (token: string, label?: string, loginHint?: string) =>
    apiFetch<{ url: string }>('/api/google/auth-url', token, {
      method: 'POST',
      body: JSON.stringify({ label, loginHint }),
    }),

  updateGoogleAccount: (
    token: string,
    accountId: string,
    body: { label?: string | null; isPrimary?: boolean }
  ) =>
    apiFetch<{ account: GoogleAccountSummary }>(`/api/google/accounts/${accountId}`, token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  disconnectGoogleAccount: (token: string, accountId: string) =>
    apiFetch<void>(`/api/google/accounts/${accountId}`, token, { method: 'DELETE' }),

  listCalendarEvents: (token: string, days = 7) =>
    apiFetch<{ events: CalendarEventItem[]; accountErrors?: GoogleAccountError[] }>(
      `/api/google/calendar/events?days=${days}`,
      token
    ),

  listGmailMessages: (token: string, maxResults = 8) =>
    apiFetch<{ messages: GmailMessageSummary[]; accountErrors?: GoogleAccountError[] }>(
      `/api/google/gmail/messages?maxResults=${maxResults}`,
      token
    ),

  // Slice 4: Docs / Files & Mandrel Bridge
  listDocs: (token: string) =>
    apiFetch<{ documents: DocumentSummary[] }>('/api/docs', token),

  uploadDoc: (token: string, file: File, opts?: { title?: string; domain?: ThreadDomain }) => {
    const form = new FormData();
    if (opts?.title) form.append('title', opts.title);
    if (opts?.domain) form.append('domain', opts.domain);
    form.append('file', file, file.name);
    return apiFetch<{ document: DocumentSummary }>('/api/docs/upload', token, {
      method: 'POST',
      body: form,
    });
  },

  getDoc: (token: string, docId: string) =>
    apiFetch<{ document: DocumentDetail }>(`/api/docs/${docId}`, token),

  deleteDoc: (token: string, docId: string) =>
    apiFetch<void>(`/api/docs/${docId}`, token, { method: 'DELETE' }),

  searchDocs: (token: string, query: string, documentId?: string) =>
    apiFetch<{ hits: DocumentSearchHit[] }>('/api/docs/search', token, {
      method: 'POST',
      body: JSON.stringify({ query, documentId }),
    }),

  pingMandrel: (token: string) =>
    apiFetch<{ ok: boolean; output?: string; error?: string }>('/api/mandrel/ping', token),

  // Slice 5: Field Image Uploads & S3 Object Storage
  uploadAttachment: (token: string, file: File) => {
    const form = new FormData();
    form.append('file', file, file.name || 'photo.jpg');
    return apiFetch<{ attachment: MrpAttachment }>('/api/attachments/upload', token, {
      method: 'POST',
      body: form,
    });
  },

  deleteAttachment: (token: string, attachmentId: string) =>
    apiFetch<void>(`/api/attachments/${attachmentId}`, token, { method: 'DELETE' }),

  // Territory Planner & Daily Scheduling Standard
  listPlannerAccounts: (
    token: string,
    opts?: { search?: string; city?: string; sort?: 'name' | 'credit' | 'least_visited' }
  ) => {
    const params = new URLSearchParams();
    if (opts?.search) params.set('search', opts.search);
    if (opts?.city) params.set('city', opts.city);
    if (opts?.sort) params.set('sort', opts.sort);
    const qs = params.toString();
    return apiFetch<{ accounts: AccountItem[] }>(
      `/api/planner/accounts${qs ? `?${qs}` : ''}`,
      token
    );
  },

  createPlannerAccount: (token: string, body: CreateAccountRequest) =>
    apiFetch<{ account: AccountItem }>('/api/planner/accounts', token, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deletePlannerAccount: (token: string, accountId: string) =>
    apiFetch<void>(`/api/planner/accounts/${accountId}`, token, { method: 'DELETE' }),

  syncPlannerAccounts: (token: string, documentId?: string) =>
    apiFetch<SyncAccountsResponse>('/api/planner/accounts/sync', token, {
      method: 'POST',
      body: JSON.stringify(documentId ? { documentId } : {}),
    }),

  listPlannerBlocks: (token: string, startDate: string, endDate: string) =>
    apiFetch<{ blocks: PlannerBlockItem[] }>(
      `/api/planner/blocks?start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}`,
      token
    ),

  upsertPlannerBlock: (token: string, body: UpsertPlannerBlockRequest) =>
    apiFetch<{ block: PlannerBlockItem }>('/api/planner/blocks', token, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  updatePlannerBlock: (token: string, blockId: string, body: UpdatePlannerBlockRequest) =>
    apiFetch<{ block: PlannerBlockItem }>(`/api/planner/blocks/${blockId}`, token, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  movePlannerBlock: (token: string, blockId: string, body: MovePlannerBlockRequest) =>
    apiFetch<{ block: PlannerBlockItem }>(`/api/planner/blocks/${blockId}/move`, token, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  syncPlannerBlockCalendar: (token: string, blockId: string) =>
    apiFetch<{ block: PlannerBlockItem }>(`/api/planner/blocks/${blockId}/sync-calendar`, token, {
      method: 'POST',
    }),

  deletePlannerBlock: (token: string, blockId: string) =>
    apiFetch<void>(`/api/planner/blocks/${blockId}`, token, { method: 'DELETE' }),
};

export async function streamChatMessage(
  token: string,
  threadId: string,
  text: string,
  modelTier: ModelTier,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
  attachmentIds?: string[]
): Promise<void> {
  const res = await fetch(`/api/threads/${threadId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      text,
      modelTier,
      ...(attachmentIds && attachmentIds.length > 0 ? { attachmentIds } : {}),
    }),
    signal,
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(errBody.error || `Stream failed (${res.status})`, res.status);
  }
  if (!res.body) {
    throw new Error('ReadableStream not supported by browser');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const dataLine = block
        .split('\n')
        .find((line) => line.startsWith('data: '));
      if (!dataLine) continue;
      try {
        const parsed = JSON.parse(dataLine.slice(6)) as ChatStreamEvent;
        onEvent(parsed);
      } catch {
        // ignore malformed keepalive lines
      }
    }
  }
}
