import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bell,
  Brain,
  Calendar,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FileText,
  Loader2,
  Mail,
  Network,
  Plus,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
  Type,
  XCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import { TEXT_SCALE_PX, useUiStore, type TextScale } from '../../state/uiStore';

function StatusBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
        ok
          ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
          : 'bg-slate-800 text-slate-400 ring-1 ring-slate-700'
      }`}
    >
      {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
      {label}
    </span>
  );
}

export function SettingsView() {
  const token = useUiStore((s) => s.token)!;
  const textScale = useUiStore((s) => s.textScale);
  const setTextScale = useUiStore((s) => s.setTextScale);
  const queryClient = useQueryClient();
  const [labelDraft, setLabelDraft] = useState('');
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [reconnectingEmail, setReconnectingEmail] = useState<string | null>(null);
  const [mandrelProjectDraft, setMandrelProjectDraft] = useState('');
  const [mandrelPingMsg, setMandrelPingMsg] = useState<string | null>(null);
  const [pingingMandrel, setPingingMandrel] = useState(false);

  const params = new URLSearchParams(window.location.search);
  const connectedEmail = params.get('google_connected');
  const oauthError = params.get('google_error');

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.getSettings(token),
  });

  const hasGoogleAccounts = (settingsQuery.data?.google.accounts.length ?? 0) > 0;

  const calendarQuery = useQuery({
    queryKey: ['google-calendar-preview'],
    queryFn: () => api.listCalendarEvents(token, 7),
    enabled: hasGoogleAccounts,
  });

  const gmailQuery = useQuery({
    queryKey: ['google-gmail-preview'],
    queryFn: () => api.listGmailMessages(token, 6),
    enabled: hasGoogleAccounts,
  });

  const updateSettingsMutation = useMutation({
    mutationFn: (patch: {
      gmailSendEnabled?: boolean;
      mandrelEnabled?: boolean;
      mandrelDefaultProject?: string | null;
      defaultTimezone?: string;
    }) => api.updateSettings(token, patch),
    onSuccess: (next) => {
      queryClient.setQueryData(['settings'], next);
    },
  });

  async function handlePingMandrel() {
    setMandrelPingMsg(null);
    setPingingMandrel(true);
    try {
      const res = await api.pingMandrel(token);
      setMandrelPingMsg(res.ok ? `Connected: ${res.output || 'pong'}` : res.error || 'Ping failed');
    } catch (err) {
      setMandrelPingMsg(err instanceof Error ? err.message : 'Ping failed');
    } finally {
      setPingingMandrel(false);
    }
  }

  const setPrimaryMutation = useMutation({
    mutationFn: (accountId: string) =>
      api.updateGoogleAccount(token, accountId, { isPrimary: true }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: (accountId: string) => api.disconnectGoogleAccount(token, accountId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['google-calendar-preview'] });
      void queryClient.invalidateQueries({ queryKey: ['google-gmail-preview'] });
    },
  });

  async function handleConnectGoogle(opts?: { label?: string | null; loginHint?: string }) {
    setConnectError(null);
    if (opts?.loginHint) {
      setReconnectingEmail(opts.loginHint);
    } else {
      setConnecting(true);
    }
    try {
      const { url } = await api.createGoogleAuthUrl(
        token,
        opts ? opts.label || undefined : labelDraft.trim() || undefined,
        opts?.loginHint
      );
      window.location.href = url;
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Failed to start Google OAuth');
      setConnecting(false);
      setReconnectingEmail(null);
    }
  }

  if (settingsQuery.isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const data = settingsQuery.data;
  if (!data) {
    return (
      <div className="p-6 text-sm text-rose-400">Failed to load Ridgy settings and status.</div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-3 py-5 sm:px-6">
      <div className="mx-auto w-full max-w-3xl space-y-5">
        <div>
          <h2 className="text-base font-semibold text-white">Settings & Connections</h2>
          <p className="text-xs text-slate-400">
            Single view of every capability, safety toggle, and connected integration in Ridgy.
          </p>
        </div>

        {connectedEmail && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200">
            Connected Google account: <strong>{connectedEmail}</strong>
          </div>
        )}
        {(oauthError || connectError) && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
            {oauthError || connectError}
          </div>
        )}

        {/* 0. Display & Text Size (per-device) */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/55 p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Type className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-white">Display & Text Size</h3>
            </div>
            <span className="text-[11px] text-slate-400">Saved per device</span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { key: 'normal', label: 'Normal', hint: `${TEXT_SCALE_PX.normal}px` },
                { key: 'large', label: 'Large', hint: `${TEXT_SCALE_PX.large}px` },
                { key: 'xl', label: 'XL', hint: `${TEXT_SCALE_PX.xl}px` },
              ] as Array<{ key: TextScale; label: string; hint: string }>
            ).map((opt) => {
              const active = textScale === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setTextScale(opt.key)}
                  className={`flex flex-col items-center justify-center rounded-xl border px-3 py-2.5 text-center transition ${
                    active
                      ? 'border-sky-400/70 bg-sky-500/15 text-sky-200 ring-1 ring-sky-400/40'
                      : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <span className="text-sm font-semibold">{opt.label}</span>
                  <span className="mt-0.5 text-[11px] text-slate-400">{opt.hint}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-3 rounded-xl border border-slate-800/80 bg-slate-950/70 px-3.5 py-2.5">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">Preview</p>
            <p className="mt-1 text-base leading-relaxed text-slate-200">
              Ridgy chat replies, prompts, and reports will display at this size on this device.
            </p>
          </div>
        </section>

        {/* 1. Safety & Agent Controls */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/55 p-4">
          <div className="mb-3 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">Agent Safety & Preferences</h3>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-3">
              <div>
                <p className="text-sm font-medium text-slate-100">Direct Gmail Sending</p>
                <p className="text-xs text-slate-400">
                  {data.settings.gmailSendEnabled
                    ? 'Enabled — Ridgy can send emails when you explicitly confirm.'
                    : 'Off (Draft-Only Mode) — Ridgy can only create Gmail drafts for your review.'}
                </p>
              </div>
              <button
                type="button"
                disabled={updateSettingsMutation.isPending}
                onClick={() =>
                  updateSettingsMutation.mutate({
                    gmailSendEnabled: !data.settings.gmailSendEnabled,
                  })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${
                  data.settings.gmailSendEnabled ? 'bg-sky-500' : 'bg-slate-700'
                }`}
                aria-label="Toggle direct Gmail sending"
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                    data.settings.gmailSendEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5">
              <div>
                <p className="text-xs font-medium text-slate-200">Default Timezone</p>
                <p className="text-[11px] text-slate-500">Used for Calendar events and reminders</p>
              </div>
              <span className="rounded-lg bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-200">
                {data.settings.defaultTimezone}
              </span>
            </div>
          </div>
        </section>

        {/* 2. Google Workspace (Multi-Account Calendar + Gmail) */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/55 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-white">
                Google Workspace (Calendar + Gmail)
              </h3>
            </div>
            <StatusBadge
              ok={data.google.oauthConfigured}
              label={data.google.oauthConfigured ? 'OAuth Configured' : 'Needs OAuth Keys'}
            />
          </div>

          {!data.google.oauthConfigured && (
            <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              Set <code className="text-amber-100">GOOGLE_CLIENT_ID</code>,{' '}
              <code className="text-amber-100">GOOGLE_CLIENT_SECRET</code>, and{' '}
              <code className="text-amber-100">GOOGLE_REDIRECT_URI</code> in <code>.env</code>.
              <div className="mt-1 text-[11px] text-amber-300/80">
                Callback URI: <code>{data.google.redirectUri}</code>
              </div>
            </div>
          )}

          {/* Connected Accounts */}
          {data.google.accounts.length > 0 ? (
            <ul className="mb-3 space-y-2">
              {data.google.accounts.map((acc) => {
                const liveErr =
                  calendarQuery.data?.accountErrors?.find(
                    (e) => e.email.toLowerCase() === acc.email.toLowerCase()
                  )?.error ??
                  gmailQuery.data?.accountErrors?.find(
                    (e) => e.email.toLowerCase() === acc.email.toLowerCase()
                  )?.error ??
                  null;
                const accountError = acc.authError || liveErr;
                const isReconnecting = reconnectingEmail === acc.email;

                return (
                  <li
                    key={acc.id}
                    className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 ${
                      accountError
                        ? 'border-amber-500/40 bg-amber-950/20'
                        : 'border-slate-800 bg-slate-950/70'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-slate-100">
                          {acc.email}
                        </span>
                        {acc.label && (
                          <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                            {acc.label}
                          </span>
                        )}
                        {acc.isPrimary && (
                          <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            Primary
                          </span>
                        )}
                        {accountError ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/30">
                            <AlertTriangle className="h-3 w-3" />
                            Needs Reconnect
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" />
                            Connected
                          </span>
                        )}
                      </div>
                      {accountError ? (
                        <p className="mt-1 text-[11px] text-amber-300/90">{accountError}</p>
                      ) : (
                        <p className="text-[11px] text-slate-500">
                          Calendar + Gmail (
                          {data.settings.gmailSendEnabled ? 'read/draft/send' : 'read + draft-only'})
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!data.google.oauthConfigured || isReconnecting || connecting}
                        onClick={() =>
                          void handleConnectGoogle({ label: acc.label, loginHint: acc.email })
                        }
                        title={`Reconnect ${acc.email} via Google OAuth`}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
                          accountError
                            ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                            : 'border border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-400 hover:text-sky-300'
                        }`}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isReconnecting ? 'animate-spin' : ''}`}
                        />
                        {isReconnecting ? 'Redirecting…' : 'Reconnect'}
                      </button>

                      {!acc.isPrimary && (
                        <button
                          type="button"
                          onClick={() => setPrimaryMutation.mutate(acc.id)}
                          title="Set as primary account for new drafts & events"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 px-2 py-1.5 text-xs text-slate-300 hover:border-amber-400/50 hover:text-amber-300"
                        >
                          <Star className="h-3.5 w-3.5" />
                          Primary
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={disconnectMutation.isPending}
                        onClick={() => {
                          if (window.confirm(`Disconnect ${acc.email} from Ridgy?`)) {
                            disconnectMutation.mutate(acc.id);
                          }
                        }}
                        title={`Disconnect ${acc.email}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 px-2 py-1.5 text-xs text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Disconnect
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mb-3 text-xs text-slate-400">
              No Google accounts connected yet. You can connect multiple accounts (e.g., Work &
              Personal) and Ridgy will search across all of them automatically.
            </p>
          )}

          {/* Add Google Account */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={labelDraft}
              onChange={(e) => setLabelDraft(e.target.value)}
              placeholder="Optional label (e.g. Work, Personal)"
              className="min-w-[12rem] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
            <button
              type="button"
              disabled={!data.google.oauthConfigured || connecting}
              onClick={() => void handleConnectGoogle()}
              className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              {connecting ? 'Redirecting…' : 'Connect Google Account'}
            </button>
          </div>

          {/* Live Upcoming Agenda + Recent Inbox Preview */}
          {hasGoogleAccounts && (
            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Calendar className="h-3.5 w-3.5 text-sky-400" />
                  Upcoming 7 Days
                </div>
                {calendarQuery.isLoading ? (
                  <p className="text-xs text-slate-500">Loading agenda…</p>
                ) : calendarQuery.isError ? (
                  <p className="text-xs text-rose-300">
                    {calendarQuery.error instanceof Error
                      ? calendarQuery.error.message
                      : 'Failed to load calendar events.'}
                  </p>
                ) : (
                  <>
                    {(calendarQuery.data?.accountErrors?.length ?? 0) > 0 && (
                      <p className="mb-2 rounded-lg bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300">
                        Needs reconnect:{' '}
                        {calendarQuery.data!.accountErrors!.map((e) => e.email).join(', ')}
                      </p>
                    )}
                    {(calendarQuery.data?.events.length ?? 0) === 0 ? (
                      <p className="text-xs text-slate-500">No upcoming events.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {calendarQuery.data!.events.slice(0, 5).map((ev) => (
                          <li key={`${ev.accountEmail}-${ev.id}`} className="text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-slate-200">
                                {ev.summary}
                              </span>
                              {ev.htmlLink && (
                                <a
                                  href={ev.htmlLink}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="shrink-0 text-slate-500 hover:text-sky-400"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500">
                              {ev.allDay
                                ? ev.start
                                : new Date(ev.start).toLocaleString(undefined, {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: 'numeric',
                                    minute: '2-digit',
                                  })}{' '}
                              · {ev.accountLabel || ev.accountEmail}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <Mail className="h-3.5 w-3.5 text-sky-400" />
                  Recent Inbox
                </div>
                {gmailQuery.isLoading ? (
                  <p className="text-xs text-slate-500">Loading inbox…</p>
                ) : gmailQuery.isError ? (
                  <p className="text-xs text-rose-300">
                    {gmailQuery.error instanceof Error
                      ? gmailQuery.error.message
                      : 'Failed to load recent messages.'}
                  </p>
                ) : (
                  <>
                    {(gmailQuery.data?.accountErrors?.length ?? 0) > 0 && (
                      <p className="mb-2 rounded-lg bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300">
                        Needs reconnect:{' '}
                        {gmailQuery.data!.accountErrors!.map((e) => e.email).join(', ')}
                      </p>
                    )}
                    {(gmailQuery.data?.messages.length ?? 0) === 0 ? (
                      <p className="text-xs text-slate-500">No recent messages.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {gmailQuery.data!.messages.slice(0, 5).map((msg) => (
                          <li key={`${msg.accountEmail}-${msg.id}`} className="text-xs">
                            <p
                              className={`truncate ${
                                msg.unread
                                  ? 'font-semibold text-white'
                                  : 'font-medium text-slate-300'
                              }`}
                            >
                              {msg.subject}
                            </p>
                            <p className="truncate text-[11px] text-slate-500">
                              {msg.from} · {msg.accountLabel || msg.accountEmail}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </section>

        {/* 3. Mandrel Engineering Bridge */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/55 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Network className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-white">Mandrel Engineering Bridge</h3>
            </div>
            <StatusBadge
              ok={data.mandrel.configured}
              label={data.mandrel.configured ? 'Key Configured' : 'Needs MANDREL_API_KEY'}
            />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-3">
              <div>
                <p className="text-sm font-medium text-slate-100">Enable Mandrel Tools in Chat</p>
                <p className="text-xs text-slate-400">
                  {data.mandrel.enabled
                    ? 'On — Ridgy can call mandrel_briefing, mandrel_search, and mandrel_store.'
                    : 'Off — Enable when you want Ridgy to read/write Mandrel projects on the go.'}
                </p>
              </div>
              <button
                type="button"
                disabled={updateSettingsMutation.isPending}
                onClick={() =>
                  updateSettingsMutation.mutate({ mandrelEnabled: !data.mandrel.enabled })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${
                  data.mandrel.enabled ? 'bg-sky-500' : 'bg-slate-700'
                }`}
                aria-label="Toggle Mandrel Bridge"
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                    data.mandrel.enabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={mandrelProjectDraft || data.mandrel.defaultProject || ''}
                onChange={(e) => setMandrelProjectDraft(e.target.value)}
                placeholder="Default Mandrel project (e.g. ridgy)"
                className="min-w-[12rem] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() =>
                  updateSettingsMutation.mutate({
                    mandrelDefaultProject: mandrelProjectDraft.trim() || null,
                  })
                }
                className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Save Project
              </button>
              <button
                type="button"
                disabled={!data.mandrel.configured || pingingMandrel}
                onClick={() => void handlePingMandrel()}
                className="rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-40"
              >
                {pingingMandrel ? 'Pinging…' : 'Test Ping'}
              </button>
            </div>

            {mandrelPingMsg && (
              <p className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-300">
                {mandrelPingMsg}
              </p>
            )}
          </div>
        </section>

        {/* 4. Runtime & Subsystem Status Inventory */}
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/55 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Cpu className="h-3.5 w-3.5 text-sky-400" />
                Models
              </div>
              <StatusBadge
                ok={data.models.geminiConfigured}
                label={data.models.geminiConfigured ? 'Live' : 'Mock'}
              />
            </div>
            <dl className="space-y-1 text-[11px] text-slate-400">
              <div className="flex justify-between">
                <dt>Default:</dt>
                <dd className="font-mono text-slate-200">{data.models.helium}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Escalation:</dt>
                <dd className="font-mono text-slate-200">{data.models.neon}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Voice STT:</dt>
                <dd className="font-mono text-slate-200">{data.models.stt}</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/55 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Brain className="h-3.5 w-3.5 text-sky-400" />
                Memory
              </div>
              <StatusBadge
                ok={data.memory.subqConfigured}
                label={data.memory.subqConfigured ? 'AutoSleep On' : 'No SubQ Key'}
              />
            </div>
            <dl className="space-y-1 text-[11px] text-slate-400">
              <div className="flex justify-between">
                <dt>Embeddings:</dt>
                <dd className="font-mono text-slate-200">{data.memory.embeddingModel}</dd>
              </div>
              <div className="flex justify-between">
                <dt>AutoSleep:</dt>
                <dd className="text-slate-200">{data.memory.consolidationInactivityMinutes}m idle</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/55 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Bell className="h-3.5 w-3.5 text-sky-400" />
                Web Push
              </div>
              <StatusBadge
                ok={data.push.vapidConfigured}
                label={data.push.vapidConfigured ? 'Ready' : 'No VAPID'}
              />
            </div>
            <dl className="space-y-1 text-[11px] text-slate-400">
              <div className="flex justify-between">
                <dt>Subscribed Devices:</dt>
                <dd className="font-semibold text-slate-200">{data.push.subscriptionCount}</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/55 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <FileText className="h-3.5 w-3.5 text-sky-400" />
                Docs & Media
              </div>
              <StatusBadge
                ok={data.storage?.backend === 's3' || data.docs.documentCount > 0}
                label={
                  data.storage?.backend === 's3'
                    ? `S3 (${data.storage.bucket})`
                    : 'Local Storage'
                }
              />
            </div>
            <p className="text-[11px] text-slate-400">
              {data.docs.documentCount} indexed docs · Field image uploads active
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
