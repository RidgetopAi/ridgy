import type { GmailMessageSummary, GmailThreadDetail, GoogleAccountError } from '@ridgy/shared';
import type { GoogleAuthService } from './google-auth.service.js';

interface GmailHeader {
  name: string;
  value: string;
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

interface GmailApiMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: {
    headers?: GmailHeader[];
    mimeType?: string;
    body?: { data?: string };
    parts?: GmailPart[];
  };
}

function getHeader(headers: GmailHeader[] | undefined, name: string): string {
  const lower = name.toLowerCase();
  return headers?.find((h) => h.name.toLowerCase() === lower)?.value ?? '';
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function extractPlainText(payload?: GmailApiMessage['payload']): string {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }
  const walk = (parts?: GmailPart[]): string | null => {
    if (!parts) return null;
    for (const part of parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
      if (part.parts) {
        const nested = walk(part.parts);
        if (nested) return nested;
      }
    }
    for (const part of parts) {
      if (part.mimeType === 'text/html' && part.body?.data) {
        return decodeBase64Url(part.body.data)
          .replace(/<style[\s\S]*?<\/style>/gi, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
    return null;
  };
  const found = walk(payload.parts);
  if (found) return found;
  if (payload.body?.data) return decodeBase64Url(payload.body.data);
  return '';
}

function buildRawMime(to: string, subject: string, body: string): string {
  const lines = [
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    body,
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

export class GmailService {
  constructor(private readonly googleAuth: GoogleAuthService) {}

  async searchMessages(
    userId: string,
    opts: { account?: string; query?: string; maxResults?: number } = {}
  ): Promise<{ messages: GmailMessageSummary[]; accountErrors: GoogleAccountError[] }> {
    const accounts = await this.googleAuth.resolveAccounts(userId, opts.account, 'all');
    const maxResults = Math.min(Math.max(opts.maxResults ?? 10, 1), 25);
    const results: Array<GmailMessageSummary & { _ts: number }> = [];
    const accountErrors: GoogleAccountError[] = [];
    let firstError: unknown = null;

    for (const acc of accounts) {
      try {
        const token = await this.googleAuth.getValidAccessToken(acc);
        const params = new URLSearchParams({ maxResults: String(maxResults) });
        if (opts.query) params.set('q', opts.query);

        const listRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!listRes.ok) {
          const errText = await listRes.text().catch(() => '');
          throw new Error(`Gmail list error (${acc.email}): ${listRes.status} ${errText.slice(0, 200)}`);
        }
        const listData = (await listRes.json()) as { messages?: Array<{ id: string }> };
        const ids = (listData.messages ?? []).slice(0, maxResults);

        const detailPromises = ids.map(async ({ id }) => {
          const msgRes = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          if (!msgRes.ok) return null;
          return (await msgRes.json()) as GmailApiMessage;
        });

        const details = await Promise.all(detailPromises);
        for (const msg of details) {
          if (!msg) continue;
          const headers = msg.payload?.headers;
          results.push({
            id: msg.id,
            threadId: msg.threadId,
            accountEmail: acc.email,
            accountLabel: acc.label,
            subject: getHeader(headers, 'Subject') || '(No subject)',
            from: getHeader(headers, 'From'),
            to: getHeader(headers, 'To'),
            date: getHeader(headers, 'Date'),
            snippet: msg.snippet ?? '',
            unread: Boolean(msg.labelIds?.includes('UNREAD')),
            _ts: Number(msg.internalDate ?? 0),
          });
        }
      } catch (err) {
        if (accounts.length === 1) throw err;
        if (!firstError) firstError = err;
        accountErrors.push({
          email: acc.email,
          error: err instanceof Error ? err.message : 'Gmail search failed',
        });
      }
    }

    if (accountErrors.length === accounts.length && firstError) {
      throw firstError;
    }

    return {
      messages: results
        .sort((a, b) => b._ts - a._ts)
        .slice(0, maxResults * accounts.length)
        .map(({ _ts: _ignore, ...rest }) => rest),
      accountErrors,
    };
  }

  async readThread(
    userId: string,
    input: { account?: string; threadId: string }
  ): Promise<GmailThreadDetail> {
    const accounts = await this.googleAuth.resolveAccounts(userId, input.account, 'all');
    let lastError = 'Thread not found';

    for (const acc of accounts) {
      let token: string;
      try {
        token = await this.googleAuth.getValidAccessToken(acc);
      } catch (err) {
        lastError = err instanceof Error ? err.message : `Auth failed (${acc.email})`;
        continue;
      }
      const res = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(input.threadId)}?format=full`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (res.status === 404) {
        continue;
      }
      if (!res.ok) {
        lastError = `Gmail thread error (${acc.email}): ${res.status}`;
        continue;
      }
      const data = (await res.json()) as { id: string; messages?: GmailApiMessage[] };
      const msgs = data.messages ?? [];
      const subject =
        msgs.length > 0 ? getHeader(msgs[0].payload?.headers, 'Subject') || '(No subject)' : '';
      return {
        threadId: data.id,
        accountEmail: acc.email,
        subject,
        messages: msgs.map((m) => ({
          id: m.id,
          from: getHeader(m.payload?.headers, 'From'),
          to: getHeader(m.payload?.headers, 'To'),
          date: getHeader(m.payload?.headers, 'Date'),
          bodyText: extractPlainText(m.payload).slice(0, 8000),
        })),
      };
    }

    throw new Error(lastError);
  }

  async createDraft(
    userId: string,
    input: {
      account?: string;
      to: string;
      subject: string;
      body: string;
      threadId?: string;
    }
  ): Promise<{ draftId: string; accountEmail: string; to: string; subject: string }> {
    const [acc] = await this.googleAuth.resolveAccounts(userId, input.account, 'primary');
    const token = await this.googleAuth.getValidAccessToken(acc);
    const raw = buildRawMime(input.to, input.subject, input.body);

    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          raw,
          ...(input.threadId ? { threadId: input.threadId } : {}),
        },
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gmail draft failed (${acc.email}): ${res.status} ${errText.slice(0, 200)}`);
    }
    const created = (await res.json()) as { id: string };
    return {
      draftId: created.id,
      accountEmail: acc.email,
      to: input.to,
      subject: input.subject,
    };
  }

  async sendEmail(
    userId: string,
    input: {
      account?: string;
      to: string;
      subject: string;
      body: string;
      threadId?: string;
    }
  ): Promise<{ messageId: string; accountEmail: string; to: string; subject: string }> {
    const [acc] = await this.googleAuth.resolveAccounts(userId, input.account, 'primary');
    const token = await this.googleAuth.getValidAccessToken(acc);
    const raw = buildRawMime(input.to, input.subject, input.body);

    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        raw,
        ...(input.threadId ? { threadId: input.threadId } : {}),
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gmail send failed (${acc.email}): ${res.status} ${errText.slice(0, 200)}`);
    }
    const sent = (await res.json()) as { id: string };
    return {
      messageId: sent.id,
      accountEmail: acc.email,
      to: input.to,
      subject: input.subject,
    };
  }
}
