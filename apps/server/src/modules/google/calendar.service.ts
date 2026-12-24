import type { CalendarEventItem, GoogleAccountError } from '@ridgy/shared';
import type { GoogleAuthService } from './google-auth.service.js';

interface GoogleCalendarApiEvent {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

function mapEvent(
  raw: GoogleCalendarApiEvent,
  accountEmail: string,
  accountLabel: string | null,
  calendarId: string
): CalendarEventItem {
  const allDay = Boolean(raw.start?.date && !raw.start?.dateTime);
  return {
    id: raw.id,
    accountEmail,
    accountLabel,
    calendarId,
    summary: raw.summary || '(No title)',
    description: raw.description ?? null,
    location: raw.location ?? null,
    start: raw.start?.dateTime ?? raw.start?.date ?? '',
    end: raw.end?.dateTime ?? raw.end?.date ?? '',
    allDay,
    htmlLink: raw.htmlLink ?? null,
  };
}

export class CalendarService {
  constructor(private readonly googleAuth: GoogleAuthService) {}

  async listEvents(
    userId: string,
    opts: {
      account?: string;
      timeMin?: string;
      timeMax?: string;
      maxResults?: number;
      query?: string;
    } = {}
  ): Promise<{ events: CalendarEventItem[]; accountErrors: GoogleAccountError[] }> {
    const accounts = await this.googleAuth.resolveAccounts(userId, opts.account, 'all');
    const timeMin = opts.timeMin ?? new Date().toISOString();
    const timeMax =
      opts.timeMax ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const maxResults = Math.min(Math.max(opts.maxResults ?? 20, 1), 50);

    const allEvents: CalendarEventItem[] = [];
    const accountErrors: GoogleAccountError[] = [];
    let firstError: unknown = null;

    for (const acc of accounts) {
      try {
        const token = await this.googleAuth.getValidAccessToken(acc);
        const params = new URLSearchParams({
          singleEvents: 'true',
          orderBy: 'startTime',
          timeMin,
          timeMax,
          maxResults: String(maxResults),
        });
        if (opts.query) params.set('q', opts.query);

        const res = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Calendar API error (${acc.email}): ${res.status} ${errText.slice(0, 200)}`);
        }
        const data = (await res.json()) as { items?: GoogleCalendarApiEvent[] };
        for (const item of data.items ?? []) {
          allEvents.push(mapEvent(item, acc.email, acc.label, 'primary'));
        }
      } catch (err) {
        if (accounts.length === 1) throw err;
        if (!firstError) firstError = err;
        accountErrors.push({
          email: acc.email,
          error: err instanceof Error ? err.message : 'Calendar fetch failed',
        });
      }
    }

    if (accountErrors.length === accounts.length && firstError) {
      throw firstError;
    }

    return {
      events: allEvents.sort((a, b) => a.start.localeCompare(b.start)),
      accountErrors,
    };
  }

  async createEvent(
    userId: string,
    input: {
      account?: string;
      summary: string;
      start: string;
      end: string;
      description?: string;
      location?: string;
      attendees?: string[];
      timeZone?: string;
    }
  ): Promise<CalendarEventItem> {
    const [acc] = await this.googleAuth.resolveAccounts(userId, input.account, 'primary');
    const token = await this.googleAuth.getValidAccessToken(acc);

    const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(input.start);
    const body: Record<string, unknown> = {
      summary: input.summary,
      description: input.description,
      location: input.location,
      start: isDateOnly
        ? { date: input.start }
        : { dateTime: input.start, ...(input.timeZone ? { timeZone: input.timeZone } : {}) },
      end: isDateOnly
        ? { date: input.end }
        : { dateTime: input.end, ...(input.timeZone ? { timeZone: input.timeZone } : {}) },
    };
    if (input.attendees && input.attendees.length > 0) {
      body.attendees = input.attendees.map((email) => ({ email }));
    }

    const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Calendar create failed (${acc.email}): ${res.status} ${errText.slice(0, 200)}`);
    }
    const created = (await res.json()) as GoogleCalendarApiEvent;
    return mapEvent(created, acc.email, acc.label, 'primary');
  }

  async updateEvent(
    userId: string,
    input: {
      account?: string;
      eventId: string;
      summary?: string;
      start?: string;
      end?: string;
      description?: string;
      location?: string;
      timeZone?: string;
    }
  ): Promise<CalendarEventItem> {
    const [acc] = await this.googleAuth.resolveAccounts(userId, input.account, 'primary');
    const token = await this.googleAuth.getValidAccessToken(acc);

    const patch: Record<string, unknown> = {};
    if (input.summary !== undefined) patch.summary = input.summary;
    if (input.description !== undefined) patch.description = input.description;
    if (input.location !== undefined) patch.location = input.location;
    if (input.start !== undefined) {
      patch.start = /^\d{4}-\d{2}-\d{2}$/.test(input.start)
        ? { date: input.start }
        : { dateTime: input.start, ...(input.timeZone ? { timeZone: input.timeZone } : {}) };
    }
    if (input.end !== undefined) {
      patch.end = /^\d{4}-\d{2}-\d{2}$/.test(input.end)
        ? { date: input.end }
        : { dateTime: input.end, ...(input.timeZone ? { timeZone: input.timeZone } : {}) };
    }

    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(input.eventId)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(patch),
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Calendar update failed (${acc.email}): ${res.status} ${errText.slice(0, 200)}`);
    }
    const updated = (await res.json()) as GoogleCalendarApiEvent;
    return mapEvent(updated, acc.email, acc.label, 'primary');
  }
}
