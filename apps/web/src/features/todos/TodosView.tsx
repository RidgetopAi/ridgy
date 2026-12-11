import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  BellRing,
  CalendarClock,
  CheckCircle2,
  Circle,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  THREAD_DOMAINS,
  type ThreadDomain,
  type TodoItem,
  type TodoPriority,
  type TodoStatus,
} from '@ridgy/shared';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const PRIORITY_STYLES: Record<TodoPriority, string> = {
  high: 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30',
  normal: 'bg-slate-700/70 text-slate-300',
  low: 'bg-slate-800 text-slate-400',
};

export function TodosView() {
  const token = useUiStore((s) => s.token)!;
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<TodoStatus>('open');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [priority, setPriority] = useState<TodoPriority>('normal');
  const [domain, setDomain] = useState<ThreadDomain>('work');
  const [remindLocal, setRemindLocal] = useState('');
  const [pushStatusMsg, setPushStatusMsg] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState(false);
  const [thisDeviceSubscribed, setThisDeviceSubscribed] = useState<boolean>(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.pushManager.getSubscription())
      .then((sub) => setThisDeviceSubscribed(Boolean(sub)))
      .catch(() => {});
  }, []);

  const todosQuery = useQuery({
    queryKey: ['todos', statusFilter],
    queryFn: () => api.listTodos(token, { status: statusFilter }),
  });

  const pushConfigQuery = useQuery({
    queryKey: ['push-config'],
    queryFn: () => api.getPushConfig(token),
  });

  const createMutation = useMutation({
    mutationFn: () => {
      const remindIso = remindLocal ? new Date(remindLocal).toISOString() : null;
      return api.createTodo(token, {
        title: title.trim(),
        notes: notes.trim() || null,
        priority,
        domain,
        dueAt: remindIso,
        remindAt: remindIso,
      });
    },
    onSuccess: () => {
      setTitle('');
      setNotes('');
      setRemindLocal('');
      void queryClient.invalidateQueries({ queryKey: ['todos'] });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (item: TodoItem) =>
      api.updateTodo(token, item.id, { status: item.status === 'open' ? 'done' : 'open' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['todos'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteTodo(token, id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['todos'] });
    },
  });

  async function handleEnablePush() {
    setPushStatusMsg(null);
    const publicKey = pushConfigQuery.data?.publicKey;
    if (!publicKey) {
      setPushStatusMsg('Set VAPID_PUBLIC_KEY & VAPID_PRIVATE_KEY in .env to enable Web Push.');
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      setPushStatusMsg('Push notifications are not supported in this browser context.');
      return;
    }

    setSubscribing(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setPushStatusMsg('Notification permission was not granted.');
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const keyBytes = urlBase64ToUint8Array(publicKey);
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes.buffer as ArrayBuffer,
      });
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('Browser returned incomplete push subscription');
      }
      await api.subscribePush(token, {
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        userAgent: navigator.userAgent,
      });
      await queryClient.invalidateQueries({ queryKey: ['push-config'] });
      setThisDeviceSubscribed(true);
      setPushStatusMsg('Push notifications enabled for this device!');
    } catch (err) {
      setPushStatusMsg(err instanceof Error ? err.message : 'Failed to enable push');
    } finally {
      setSubscribing(false);
    }
  }

  async function handleTestPush() {
    setPushStatusMsg(null);
    try {
      const res = await api.sendTestPush(token);
      setPushStatusMsg(
        res.sent > 0
          ? `Sent test notification to ${res.sent} device(s).`
          : 'No active push devices yet — click Enable Push first.'
      );
    } catch (err) {
      setPushStatusMsg(err instanceof Error ? err.message : 'Test push failed');
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || createMutation.isPending) return;
    createMutation.mutate();
  }

  const todos = todosQuery.data?.todos ?? [];
  const pushCfg = pushConfigQuery.data;

  return (
    <div className="flex-1 overflow-y-auto px-3 py-5 sm:px-6">
      <div className="mx-auto w-full max-w-3xl space-y-5">
        {/* Header + Push Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Todos & Reminders</h2>
            <p className="text-xs text-slate-400">
              Ask Ridgy in chat to add or check items, or manage them directly here.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!thisDeviceSubscribed && (
              <button
                type="button"
                disabled={subscribing}
                onClick={() => void handleEnablePush()}
                className="flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
              >
                <Bell className="h-3.5 w-3.5" />
                {subscribing ? 'Enabling…' : 'Enable Push on This Device'}
              </button>
            )}

            {pushCfg && pushCfg.subscriptionCount > 0 && (
              <button
                type="button"
                onClick={() => void handleTestPush()}
                className="flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25"
              >
                <BellRing className="h-3.5 w-3.5" />
                Test Push ({pushCfg.subscriptionCount})
              </button>
            )}
          </div>
        </div>

        {pushStatusMsg && (
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-200">
            {pushStatusMsg}
          </div>
        )}

        {/* Quick-add Form */}
        <form
          onSubmit={handleSubmit}
          className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4"
        >
          <div className="flex gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Add a todo or reminder…"
              className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!title.trim() || createMutation.isPending}
              className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              Add
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="datetime-local"
              value={remindLocal}
              onChange={(e) => setRemindLocal(e.target.value)}
              className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
              title="Due & Remind At"
            />
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as TodoPriority)}
              className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
            >
              <option value="low">Low priority</option>
              <option value="normal">Normal priority</option>
              <option value="high">High priority</option>
            </select>
            <select
              value={domain}
              onChange={(e) => setDomain(e.target.value as ThreadDomain)}
              className="rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs capitalize text-slate-200 focus:border-sky-400 focus:outline-none"
            >
              {THREAD_DOMAINS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional notes…"
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </form>

        {/* Status Filter */}
        <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900 p-1 text-xs">
          <button
            type="button"
            onClick={() => setStatusFilter('open')}
            className={`rounded-lg px-3 py-1 font-medium transition ${
              statusFilter === 'open' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Open
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('done')}
            className={`rounded-lg px-3 py-1 font-medium transition ${
              statusFilter === 'done' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Completed
          </button>
        </div>

        {/* Todo List */}
        {todosQuery.isLoading ? (
          <div className="flex justify-center py-10 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : todos.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-8 text-center">
            <p className="text-sm text-slate-300">
              {statusFilter === 'open' ? 'All clear — no open todos.' : 'No completed todos yet.'}
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {todos.map((item) => (
              <li
                key={item.id}
                className="flex items-start gap-3 rounded-2xl border border-slate-800/80 bg-slate-900/50 px-4 py-3"
              >
                <button
                  type="button"
                  onClick={() => toggleMutation.mutate(item)}
                  className="mt-0.5 shrink-0 text-slate-400 transition hover:text-sky-400"
                  title={item.status === 'open' ? 'Mark complete' : 'Reopen'}
                >
                  {item.status === 'done' ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  ) : (
                    <Circle className="h-5 w-5" />
                  )}
                </button>

                <div className="min-w-0 flex-1">
                  <p
                    className={`text-sm font-medium ${
                      item.status === 'done' ? 'text-slate-500 line-through' : 'text-slate-100'
                    }`}
                  >
                    {item.title}
                  </p>
                  {item.notes && <p className="mt-0.5 text-xs text-slate-400">{item.notes}</p>}

                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span
                      className={`rounded-md px-1.5 py-0.5 font-medium capitalize ${PRIORITY_STYLES[item.priority]}`}
                    >
                      {item.priority}
                    </span>
                    <span className="rounded-md bg-slate-800 px-1.5 py-0.5 capitalize text-slate-300">
                      {item.domain}
                    </span>
                    {item.remindAt && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/10 px-1.5 py-0.5 text-sky-300">
                        <CalendarClock className="h-3 w-3" />
                        {new Date(item.remindAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                        {item.remindedAt ? ' · sent' : ''}
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => deleteMutation.mutate(item.id)}
                  title="Delete todo"
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
