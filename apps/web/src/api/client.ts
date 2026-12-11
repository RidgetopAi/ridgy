import type {
  AuthSessionResponse,
  ChatStreamEvent,
  CreateThreadRequest,
  MemoryBriefingResponse,
  ModelTier,
  Mrp,
  Thread,
  ThreadDomain,
  TranscribeResponse,
  UpdateMrpRequest,
  UpdateThreadRequest,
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
};

export async function streamChatMessage(
  token: string,
  threadId: string,
  text: string,
  modelTier: ModelTier,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`/api/threads/${threadId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ text, modelTier }),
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
