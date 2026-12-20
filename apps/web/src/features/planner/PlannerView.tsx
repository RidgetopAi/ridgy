import { useMemo, useState, type DragEvent, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  CalendarCheck2,
  CalendarPlus,
  CalendarRange,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  GripVertical,
  Loader2,
  MapPin,
  Phone,
  PhoneCall,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  PLANNER_SLOTS,
  type AccountItem,
  type PlannerBlockItem,
  type PlannerSlotDefinition,
  type PlannerSlotKey,
} from '@ridgy/shared';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';
import { SlotEditorModal } from './SlotEditorModal';

function toYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseYmdLocal(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function getMondayOfWeek(refDate: Date): Date {
  const d = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate(), 12, 0, 0);
  const dow = d.getDay(); // 0=Sun, 1=Mon, ...
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return d;
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

function formatShortDayHeader(ymd: string): { weekday: string; monthDay: string } {
  const dt = parseYmdLocal(ymd);
  return {
    weekday: new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(dt),
    monthDay: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(dt),
  };
}

function formatWeekRangeLabel(mondayYmd: string, fridayYmd: string): string {
  const mon = parseYmdLocal(mondayYmd);
  const fri = parseYmdLocal(fridayYmd);
  const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
  return `${fmt.format(mon)} – ${fmt.format(fri)}, ${fri.getFullYear()}`;
}

function formatDaysAgo(iso: string | null): string | null {
  if (!iso) return null;
  const diffDays = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (diffDays <= 0) return 'Visited today';
  if (diffDays === 1) return 'Visited 1d ago';
  return `Visited ${diffDays}d ago`;
}

function buildMapsUrl(acc: {
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  name: string;
}): string {
  const query = [acc.address, acc.city, acc.state, acc.zip].filter(Boolean).join(', ') || acc.name;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

const ANCHOR_SLOTS = PLANNER_SLOTS.filter((s) => s.kind !== 'buffer');

export function PlannerView() {
  const token = useUiStore((s) => s.token)!;
  const queryClient = useQueryClient();

  const todayYmd = useMemo(() => toYmd(new Date()), []);
  const [weekMonday, setWeekMonday] = useState<Date>(() => getMondayOfWeek(new Date()));
  const [selectedDayYmd, setSelectedDayYmd] = useState<string>(() => {
    const now = new Date();
    const dow = now.getDay();
    if (dow === 0 || dow === 6) return toYmd(getMondayOfWeek(now));
    return toYmd(now);
  });
  const [layoutMode, setLayoutMode] = useState<'week' | 'day'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'day' : 'week'
  );
  const [showBuffersInWeek, setShowBuffersInWeek] = useState(false);
  const [mobileAccountsOpen, setMobileAccountsOpen] = useState(false);

  // Account side panel controls
  const [accountSearch, setAccountSearch] = useState('');
  const [cityFilter, setCityFilter] = useState('all');
  const [accountSort, setAccountSort] = useState<'name' | 'credit' | 'least_visited'>('name');
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [newAccName, setNewAccName] = useState('');
  const [newAccCity, setNewAccCity] = useState('');
  const [newAccContact, setNewAccContact] = useState('');
  const [newAccPhone, setNewAccPhone] = useState('');

  // Drag & drop + feedback state
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [calendarError, setCalendarError] = useState<string | null>(null);

  // Modal state
  const [editingSlot, setEditingSlot] = useState<{
    planDate: string;
    slotKey: PlannerSlotKey;
    prefillAccount?: AccountItem | null;
  } | null>(null);

  const weekDays = useMemo(() => {
    return Array.from({ length: 5 }, (_, i) => toYmd(addDays(weekMonday, i)));
  }, [weekMonday]);

  const startDate = weekDays[0];
  const endDate = weekDays[4];

  const blocksQuery = useQuery({
    queryKey: ['planner-blocks', startDate, endDate],
    queryFn: () => api.listPlannerBlocks(token, startDate, endDate),
  });

  const accountsQuery = useQuery({
    queryKey: ['planner-accounts', accountSort],
    queryFn: () => api.listPlannerAccounts(token, { sort: accountSort }),
  });

  const blocks = blocksQuery.data?.blocks ?? [];
  const accounts = accountsQuery.data?.accounts ?? [];

  const blockMap = useMemo(() => {
    const map = new Map<string, PlannerBlockItem>();
    for (const b of blocks) {
      map.set(`${b.planDate}|${b.slotKey}`, b);
    }
    return map;
  }, [blocks]);

  const scheduledAccountDays = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const b of blocks) {
      if (!b.accountId) continue;
      const dayLabel = formatShortDayHeader(b.planDate).weekday;
      const arr = map.get(b.accountId) ?? [];
      if (!arr.includes(dayLabel)) arr.push(dayLabel);
      map.set(b.accountId, arr);
    }
    return map;
  }, [blocks]);

  const cities = useMemo(() => {
    const set = new Set<string>();
    for (const a of accounts) {
      if (a.city) set.add(a.city);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    return accounts.filter((a) => {
      if (cityFilter !== 'all' && (a.city ?? '').toLowerCase() !== cityFilter.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      return `${a.name} ${a.dbaName ?? ''} ${a.accountCode} ${a.city ?? ''} ${a.contactName ?? ''} ${a.phone ?? ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [accounts, accountSearch, cityFilter]);

  function flashStatus(kind: 'ok' | 'err', text: string) {
    setStatusBanner({ kind, text });
    window.setTimeout(() => {
      setStatusBanner((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }

  const syncAccountsMutation = useMutation({
    mutationFn: () => api.syncPlannerAccounts(token),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['planner-accounts'] });
      flashStatus('ok', `Synced ${res.upsertedCount} accounts from "${res.documentTitle}".`);
    },
    onError: (err) => {
      flashStatus('err', err instanceof Error ? err.message : 'Failed to sync Master Account List');
    },
  });

  const createAccountMutation = useMutation({
    mutationFn: () =>
      api.createPlannerAccount(token, {
        name: newAccName.trim(),
        city: newAccCity.trim() || null,
        contactName: newAccContact.trim() || null,
        phone: newAccPhone.trim() || null,
      }),
    onSuccess: ({ account }) => {
      void queryClient.invalidateQueries({ queryKey: ['planner-accounts'] });
      setNewAccName('');
      setNewAccCity('');
      setNewAccContact('');
      setNewAccPhone('');
      setShowAddAccount(false);
      flashStatus('ok', `Added account "${account.name}".`);
    },
    onError: (err) => {
      flashStatus('err', err instanceof Error ? err.message : 'Failed to add account');
    },
  });

  const upsertBlockMutation = useMutation({
    mutationFn: (payload: Parameters<typeof api.upsertPlannerBlock>[1]) =>
      api.upsertPlannerBlock(token, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['planner-blocks'] });
      void queryClient.invalidateQueries({ queryKey: ['planner-accounts'] });
      setEditingSlot(null);
      setCalendarError(null);
    },
    onError: (err) => {
      flashStatus('err', err instanceof Error ? err.message : 'Failed to save block');
    },
  });

  const quickUpdateMutation = useMutation({
    mutationFn: ({
      blockId,
      patch,
    }: {
      blockId: string;
      patch: Parameters<typeof api.updatePlannerBlock>[2];
    }) => api.updatePlannerBlock(token, blockId, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['planner-blocks'] });
      void queryClient.invalidateQueries({ queryKey: ['planner-accounts'] });
    },
  });

  const moveBlockMutation = useMutation({
    mutationFn: ({
      blockId,
      planDate,
      slotKey,
    }: {
      blockId: string;
      planDate: string;
      slotKey: PlannerSlotKey;
    }) => api.movePlannerBlock(token, blockId, { planDate, slotKey }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['planner-blocks'] });
    },
  });

  const deleteBlockMutation = useMutation({
    mutationFn: (blockId: string) => api.deletePlannerBlock(token, blockId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['planner-blocks'] });
      void queryClient.invalidateQueries({ queryKey: ['planner-accounts'] });
      setEditingSlot(null);
    },
  });

  const syncCalendarMutation = useMutation({
    mutationFn: (blockId: string) => api.syncPlannerBlockCalendar(token, blockId),
    onSuccess: ({ block }) => {
      void queryClient.invalidateQueries({ queryKey: ['planner-blocks'] });
      setCalendarError(null);
      flashStatus('ok', `Synced "${block.title}" to Google Calendar.`);
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : 'Google Calendar sync failed';
      setCalendarError(msg);
      flashStatus('err', msg);
    },
  });

  function shiftWeek(deltaWeeks: number) {
    const nextMon = addDays(weekMonday, deltaWeeks * 7);
    setWeekMonday(nextMon);
    setSelectedDayYmd(toYmd(nextMon));
  }

  function jumpToToday() {
    const now = new Date();
    const mon = getMondayOfWeek(now);
    setWeekMonday(mon);
    const dow = now.getDay();
    setSelectedDayYmd(dow === 0 || dow === 6 ? toYmd(mon) : toYmd(now));
  }

  // Drag handlers
  function handleAccountDragStart(e: DragEvent, account: AccountItem) {
    e.dataTransfer.setData('application/x-ridgy-account', account.id);
    e.dataTransfer.setData('text/plain', account.dbaName || account.name);
    e.dataTransfer.effectAllowed = 'copy';
  }

  function handleBlockDragStart(e: DragEvent, block: PlannerBlockItem) {
    e.dataTransfer.setData('application/x-ridgy-block', block.id);
    e.dataTransfer.setData('text/plain', block.title);
    e.dataTransfer.effectAllowed = 'move';
  }

  function handleSlotDragOver(e: DragEvent, cellKey: string) {
    e.preventDefault();
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes('application/x-ridgy-block')
      ? 'move'
      : 'copy';
    if (dragOverKey !== cellKey) setDragOverKey(cellKey);
  }

  function handleSlotDrop(e: DragEvent, planDate: string, slotKey: PlannerSlotKey) {
    e.preventDefault();
    setDragOverKey(null);

    const draggedBlockId = e.dataTransfer.getData('application/x-ridgy-block');
    if (draggedBlockId) {
      moveBlockMutation.mutate({ blockId: draggedBlockId, planDate, slotKey });
      return;
    }

    const draggedAccountId = e.dataTransfer.getData('application/x-ridgy-account');
    if (draggedAccountId) {
      const acc = accounts.find((a) => a.id === draggedAccountId);
      if (!acc) return;
      upsertBlockMutation.mutate({
        planDate,
        slotKey,
        accountId: acc.id,
        title: acc.dbaName || acc.name,
      });
    }
  }

  function handleQuickScheduleAccount(acc: AccountItem) {
    // Pick first open anchor slot on selectedDayYmd (or default to pop_in_1)
    const targetDate = weekDays.includes(selectedDayYmd) ? selectedDayYmd : weekDays[0];
    const openSlot =
      ANCHOR_SLOTS.find((s) => !blockMap.has(`${targetDate}|${s.key}`))?.key ?? 'pop_in_1';
    setMobileAccountsOpen(false);
    setCalendarError(null);
    setEditingSlot({ planDate: targetDate, slotKey: openSlot, prefillAccount: acc });
  }

  function handleAddAccountSubmit(e: FormEvent) {
    e.preventDefault();
    if (!newAccName.trim()) return;
    createAccountMutation.mutate();
  }

  const visibleWeekSlots: readonly PlannerSlotDefinition[] = showBuffersInWeek
    ? PLANNER_SLOTS
    : ANCHOR_SLOTS;

  const activeModalBlock = editingSlot
    ? blockMap.get(`${editingSlot.planDate}|${editingSlot.slotKey}`) ??
      (editingSlot.prefillAccount
        ? ({
            id: '',
            userId: '',
            planDate: editingSlot.planDate,
            slotKey: editingSlot.slotKey,
            accountId: editingSlot.prefillAccount.id,
            title: editingSlot.prefillAccount.dbaName || editingSlot.prefillAccount.name,
            customStartTime: null,
            customEndTime: null,
            purpose: null,
            outcomeNotes: null,
            contactedPrior: false,
            completed: false,
            completedAt: null,
            googleEventId: null,
            googleEventLink: null,
            googleAccountEmail: null,
            createdAt: '',
            updatedAt: '',
            account: editingSlot.prefillAccount,
          } as PlannerBlockItem)
        : null)
    : null;

  const isExistingModalBlock = Boolean(
    editingSlot && blockMap.has(`${editingSlot.planDate}|${editingSlot.slotKey}`)
  );

  const accountsPanelContent = (
    <div className="flex h-full flex-col border-l border-slate-800/90 bg-slate-950/95">
      {/* Side Panel Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-3">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-white">
            Accounts <span className="text-slate-400">({accounts.length})</span>
          </h3>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => syncAccountsMutation.mutate()}
            disabled={syncAccountsMutation.isPending}
            title="Sync from Master_Account_List in Docs"
            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-xs font-medium text-sky-300 transition hover:bg-sky-500/25 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncAccountsMutation.isPending ? 'animate-spin' : ''}`}
            />
            Sync
          </button>
          <button
            type="button"
            onClick={() => setShowAddAccount((v) => !v)}
            title="Add account manually"
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMobileAccountsOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
            aria-label="Close accounts panel"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Optional Add Account Form */}
      {showAddAccount && (
        <form
          onSubmit={handleAddAccountSubmit}
          className="space-y-2 border-b border-slate-800 bg-slate-900/70 p-3"
        >
          <input
            type="text"
            value={newAccName}
            onChange={(e) => setNewAccName(e.target.value)}
            placeholder="Account name *"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
          />
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              value={newAccCity}
              onChange={(e) => setNewAccCity(e.target.value)}
              placeholder="City"
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
            <input
              type="text"
              value={newAccContact}
              onChange={(e) => setNewAccContact(e.target.value)}
              placeholder="Contact"
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={newAccPhone}
              onChange={(e) => setNewAccPhone(e.target.value)}
              placeholder="Phone"
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!newAccName.trim() || createAccountMutation.isPending}
              className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
            >
              Add
            </button>
          </div>
        </form>
      )}

      {/* Search + City Filter + Sort */}
      <div className="space-y-2 border-b border-slate-800/80 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={accountSearch}
            onChange={(e) => setAccountSearch(e.target.value)}
            placeholder="Filter accounts, city, contact…"
            className="w-full rounded-xl border border-slate-800 bg-slate-900 py-2 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={cityFilter}
            onChange={(e) => setCityFilter(e.target.value)}
            aria-label="Filter by city"
            className="rounded-lg border border-slate-800 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
          >
            <option value="all">All Cities ({cities.length})</option>
            {cities.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={accountSort}
            onChange={(e) => setAccountSort(e.target.value as 'name' | 'credit' | 'least_visited')}
            aria-label="Sort accounts"
            className="rounded-lg border border-slate-800 bg-slate-900 px-2 py-1.5 text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
          >
            <option value="name">Sort: A–Z</option>
            <option value="credit">Sort: Credit Line</option>
            <option value="least_visited">Sort: Overdue</option>
          </select>
        </div>
        <p className="hidden text-[11px] text-slate-500 lg:block">
          Drag any account onto a time block on the left.
        </p>
      </div>

      {/* Draggable Account Cards */}
      <div className="flex-1 overflow-y-auto p-2.5">
        {accountsQuery.isLoading ? (
          <div className="flex items-center justify-center py-10 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : accounts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-4 text-center">
            <p className="text-xs font-medium text-slate-200">No accounts loaded yet</p>
            <p className="mt-1 text-xs text-slate-400">
              Pull your uploaded <code>Master_Account_List.pdf</code> straight from Ridgy Docs.
            </p>
            <button
              type="button"
              onClick={() => syncAccountsMutation.mutate()}
              disabled={syncAccountsMutation.isPending}
              className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              {syncAccountsMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Sync Master_Account_List
            </button>
          </div>
        ) : filteredAccounts.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-500">No accounts match that filter.</p>
        ) : (
          <div className="space-y-1.5">
            {filteredAccounts.map((acc) => {
              const schedDays = scheduledAccountDays.get(acc.id);
              const visitedLabel = formatDaysAgo(acc.lastVisitedAt);
              return (
                <div
                  key={acc.id}
                  draggable
                  onDragStart={(e) => handleAccountDragStart(e, acc)}
                  className="group cursor-grab rounded-xl border border-slate-800/90 bg-slate-900/70 p-2.5 transition hover:border-sky-500/50 hover:bg-slate-900 active:cursor-grabbing"
                >
                  <div className="flex items-start gap-2">
                    <GripVertical className="mt-0.5 hidden h-4 w-4 shrink-0 text-slate-600 group-hover:text-sky-400 lg:block" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <p className="truncate text-xs font-semibold text-slate-100">
                          {acc.dbaName || acc.name}
                        </p>
                        <button
                          type="button"
                          onClick={() => handleQuickScheduleAccount(acc)}
                          title="Schedule into a block"
                          className="shrink-0 rounded-md bg-slate-800 px-1.5 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                        >
                          + Slot
                        </button>
                      </div>
                      {acc.dbaName && (
                        <p className="truncate text-[11px] text-slate-500">{acc.name}</p>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                        {acc.city && (
                          <span className="font-medium text-slate-300">
                            {acc.city}
                            {acc.state ? `, ${acc.state}` : ''}
                          </span>
                        )}
                        {acc.contactName && <span className="truncate">{acc.contactName}</span>}
                        {acc.creditLine !== null && acc.creditLine > 0 && (
                          <span className="text-emerald-400/80">
                            ${(acc.creditLine / 1000).toFixed(acc.creditLine % 1000 === 0 ? 0 : 1)}k
                          </span>
                        )}
                      </div>
                      {(schedDays || visitedLabel) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {schedDays && (
                            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                              Scheduled {schedDays.join(', ')}
                            </span>
                          )}
                          {visitedLabel && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                              {visitedLabel}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Main Left Area: Block Schedule */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/80 px-3 py-2.5 sm:px-5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => shiftWeek(-1)}
              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
              title="Previous week"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={jumpToToday}
              className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              This Week
            </button>
            <button
              type="button"
              onClick={() => shiftWeek(1)}
              className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
              title="Next week"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="ml-1 text-sm font-semibold text-white">
              {formatWeekRangeLabel(startDate, endDate)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Week / Day Toggle */}
            <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setLayoutMode('week')}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  layoutMode === 'week'
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Week
              </button>
              <button
                type="button"
                onClick={() => setLayoutMode('day')}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  layoutMode === 'day'
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Day (8 Blocks)
              </button>
            </div>

            {layoutMode === 'week' && (
              <button
                type="button"
                onClick={() => setShowBuffersInWeek((v) => !v)}
                className={`rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                  showBuffersInWeek
                    ? 'border-indigo-500/50 bg-indigo-500/15 text-indigo-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                {showBuffersInWeek ? 'Showing All 8 Blocks' : '+ Prep & Admin'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileAccountsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-slate-800 lg:hidden"
            >
              <Building2 className="h-3.5 w-3.5" />
              Accounts ({accounts.length})
            </button>
          </div>
        </div>

        {/* Status Banner */}
        {statusBanner && (
          <div
            className={`border-b px-4 py-2 text-xs font-medium ${
              statusBanner.kind === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            {statusBanner.text}
          </div>
        )}

        {/* Schedule Body */}
        <div className="flex-1 overflow-auto p-3 sm:p-4">
          {blocksQuery.isLoading ? (
            <div className="flex items-center justify-center py-16 text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : layoutMode === 'week' ? (
            /* ── WEEK VIEW (Mon–Fri Grid) ── */
            <div className="min-w-[780px]">
              {/* Column Headers */}
              <div className="mb-2 grid grid-cols-[148px_repeat(5,minmax(0,1fr))] gap-2">
                <div className="flex items-center gap-1.5 px-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <CalendarRange className="h-3.5 w-3.5" />
                  Daily Standard
                </div>
                {weekDays.map((ymd) => {
                  const { weekday, monthDay } = formatShortDayHeader(ymd);
                  const isToday = ymd === todayYmd;
                  return (
                    <button
                      key={ymd}
                      type="button"
                      onClick={() => {
                        setSelectedDayYmd(ymd);
                        setLayoutMode('day');
                      }}
                      title="Open full 8-block Day View"
                      className={`rounded-xl border px-3 py-2 text-left transition ${
                        isToday
                          ? 'border-sky-500/50 bg-sky-500/15 text-white'
                          : 'border-slate-800/90 bg-slate-900/60 text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold uppercase tracking-wider">
                          {weekday}
                        </span>
                        {isToday && (
                          <span className="rounded-full bg-sky-400 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
                            TODAY
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">{monthDay}</p>
                    </button>
                  );
                })}
              </div>

              {/* Slot Rows */}
              <div className="space-y-2">
                {visibleWeekSlots.map((slot) => {
                  const isPopIn = slot.kind === 'pop_in';
                  const isMeeting = slot.kind === 'meeting';
                  return (
                    <div
                      key={slot.key}
                      className="grid grid-cols-[148px_repeat(5,minmax(0,1fr))] gap-2"
                    >
                      {/* Row Label */}
                      <div
                        className={`flex flex-col justify-center rounded-xl border px-2.5 py-2 ${
                          isMeeting
                            ? 'border-indigo-500/30 bg-indigo-500/10'
                            : isPopIn
                              ? 'border-amber-500/30 bg-amber-500/10'
                              : 'border-slate-800/80 bg-slate-900/40'
                        }`}
                      >
                        <span
                          className={`text-xs font-semibold ${
                            isMeeting
                              ? 'text-indigo-200'
                              : isPopIn
                                ? 'text-amber-200'
                                : 'text-slate-300'
                          }`}
                        >
                          {slot.shortLabel}
                        </span>
                        <span className="mt-0.5 text-[11px] text-slate-400">{slot.timeLabel}</span>
                        {slot.requiresContactPrior && (
                          <span className="mt-1 text-[10px] font-medium uppercase tracking-wide text-amber-400/90">
                            Contact prior
                          </span>
                        )}
                      </div>

                      {/* 5 Day Cells */}
                      {weekDays.map((ymd) => {
                        const cellKey = `${ymd}|${slot.key}`;
                        const block = blockMap.get(cellKey) ?? null;
                        const isOver = dragOverKey === cellKey;

                        return (
                          <div
                            key={cellKey}
                            onDragOver={(e) => handleSlotDragOver(e, cellKey)}
                            onDragLeave={() => {
                              if (dragOverKey === cellKey) setDragOverKey(null);
                            }}
                            onDrop={(e) => handleSlotDrop(e, ymd, slot.key)}
                            className={`min-h-[108px] rounded-xl border p-2 transition ${
                              isOver
                                ? 'border-sky-400 bg-sky-500/20 ring-2 ring-sky-400/50'
                                : block
                                  ? block.completed
                                    ? 'border-emerald-500/35 bg-emerald-950/25'
                                    : isMeeting
                                      ? 'border-indigo-500/35 bg-slate-900/90'
                                      : isPopIn
                                        ? 'border-amber-500/35 bg-slate-900/90'
                                        : 'border-slate-700/80 bg-slate-900/75'
                                  : 'border-dashed border-slate-800 bg-slate-900/30 hover:border-slate-700'
                            }`}
                          >
                            {block ? (
                              <div
                                draggable
                                onDragStart={(e) => handleBlockDragStart(e, block)}
                                onClick={() => {
                                  setCalendarError(null);
                                  setEditingSlot({ planDate: ymd, slotKey: slot.key });
                                }}
                                className="flex h-full cursor-pointer flex-col justify-between gap-1.5"
                              >
                                <div>
                                  <div className="flex items-start justify-between gap-1">
                                    <p
                                      className={`line-clamp-2 text-xs font-semibold leading-snug ${
                                        block.completed
                                          ? 'text-slate-400 line-through'
                                          : 'text-white'
                                      }`}
                                    >
                                      {block.title}
                                    </p>
                                    {block.googleEventId && (
                                      <span title="Synced to Google Calendar" className="shrink-0">
                                        <CalendarCheck2 className="h-3.5 w-3.5 text-emerald-400" />
                                      </span>
                                    )}
                                  </div>

                                  {(block.account?.city || block.customStartTime) && (
                                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
                                      {block.account?.city && (
                                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                                          {block.account.city}
                                        </span>
                                      )}
                                      {block.customStartTime && (
                                        <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
                                          <Clock className="h-2.5 w-2.5" />
                                          {block.customStartTime}
                                        </span>
                                      )}
                                    </div>
                                  )}

                                  {block.purpose && (
                                    <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-300">
                                      {block.purpose}
                                    </p>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-1 pt-1">
                                  {slot.requiresContactPrior ? (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        quickUpdateMutation.mutate({
                                          blockId: block.id,
                                          patch: { contactedPrior: !block.contactedPrior },
                                        });
                                      }}
                                      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition ${
                                        block.contactedPrior
                                          ? 'bg-emerald-500/15 text-emerald-300'
                                          : 'bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                                      }`}
                                    >
                                      <PhoneCall className="h-2.5 w-2.5" />
                                      {block.contactedPrior ? 'Contacted' : 'Call first'}
                                    </button>
                                  ) : (
                                    <span />
                                  )}

                                  <div className="flex items-center gap-1">
                                    {block.account?.phone && (
                                      <a
                                        href={`tel:${block.account.phone.replace(/[^\d+]/g, '')}`}
                                        onClick={(e) => e.stopPropagation()}
                                        title={`Call ${block.account.contactName || block.title}: ${block.account.phone}`}
                                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                                      >
                                        <Phone className="h-3 w-3" />
                                      </a>
                                    )}
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        quickUpdateMutation.mutate({
                                          blockId: block.id,
                                          patch: { completed: !block.completed },
                                        });
                                      }}
                                      title={block.completed ? 'Mark open' : 'Mark completed'}
                                      className={`rounded p-1 transition ${
                                        block.completed
                                          ? 'text-emerald-400 hover:bg-slate-800'
                                          : 'text-slate-500 hover:bg-slate-800 hover:text-emerald-300'
                                      }`}
                                    >
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setCalendarError(null);
                                  setEditingSlot({ planDate: ymd, slotKey: slot.key });
                                }}
                                className="flex h-full min-h-[90px] w-full flex-col items-center justify-center rounded-lg text-center text-[11px] text-slate-600 transition hover:bg-slate-800/40 hover:text-slate-300"
                              >
                                <Plus className="mb-1 h-4 w-4 opacity-70" />
                                <span>Drop or add</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* ── DAY VIEW (Full 8-Block Daily Scheduling Standard) ── */
            <div className="mx-auto max-w-3xl space-y-3">
              {/* Day Selector Pills */}
              <div className="grid grid-cols-5 gap-1.5">
                {weekDays.map((ymd) => {
                  const { weekday, monthDay } = formatShortDayHeader(ymd);
                  const active = ymd === selectedDayYmd;
                  const isToday = ymd === todayYmd;
                  return (
                    <button
                      key={ymd}
                      type="button"
                      onClick={() => setSelectedDayYmd(ymd)}
                      className={`rounded-xl border px-2 py-2 text-center transition ${
                        active
                          ? 'border-sky-400 bg-sky-500/20 text-white'
                          : isToday
                            ? 'border-sky-500/40 bg-slate-900 text-sky-200'
                            : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <p className="text-xs font-semibold uppercase">{weekday}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{monthDay}</p>
                    </button>
                  );
                })}
              </div>

              {/* All 8 Daily Standard Blocks */}
              <div className="space-y-2.5">
                {PLANNER_SLOTS.map((slot) => {
                  const cellKey = `${selectedDayYmd}|${slot.key}`;
                  const block = blockMap.get(cellKey) ?? null;
                  const isOver = dragOverKey === cellKey;
                  const isPopIn = slot.kind === 'pop_in';
                  const isMeeting = slot.kind === 'meeting';

                  return (
                    <div
                      key={slot.key}
                      onDragOver={(e) => handleSlotDragOver(e, cellKey)}
                      onDragLeave={() => {
                        if (dragOverKey === cellKey) setDragOverKey(null);
                      }}
                      onDrop={(e) => handleSlotDrop(e, selectedDayYmd, slot.key)}
                      className={`rounded-2xl border p-3.5 transition ${
                        isOver
                          ? 'border-sky-400 bg-sky-500/20 ring-2 ring-sky-400/50'
                          : isMeeting
                            ? 'border-indigo-500/35 bg-slate-900/80'
                            : isPopIn
                              ? 'border-amber-500/35 bg-slate-900/80'
                              : 'border-slate-800/80 bg-slate-900/40'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-md bg-slate-950 px-2 py-0.5 text-xs font-semibold text-sky-300">
                              {block?.customStartTime
                                ? `${block.customStartTime}${block.customEndTime ? `–${block.customEndTime}` : ''}`
                                : slot.timeLabel}
                            </span>
                            <span
                              className={`text-sm font-semibold ${
                                isMeeting
                                  ? 'text-indigo-200'
                                  : isPopIn
                                    ? 'text-amber-200'
                                    : 'text-slate-300'
                              }`}
                            >
                              {slot.label}
                            </span>
                          </div>
                          {!block && (
                            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                              {slot.standardPurpose}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setCalendarError(null);
                            setEditingSlot({ planDate: selectedDayYmd, slotKey: slot.key });
                          }}
                          className="shrink-0 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-400 hover:text-sky-200"
                        >
                          {block ? 'Edit' : '+ Assign'}
                        </button>
                      </div>

                      {block && (
                        <div className="mt-3 space-y-2.5 border-t border-slate-800/80 pt-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <h4
                                className={`text-base font-semibold ${
                                  block.completed ? 'text-slate-400 line-through' : 'text-white'
                                }`}
                              >
                                {block.title}
                              </h4>
                              {block.account && (
                                <p className="mt-0.5 text-xs text-slate-400">
                                  {[
                                    block.account.address,
                                    block.account.city,
                                    block.account.state,
                                  ]
                                    .filter(Boolean)
                                    .join(', ')}
                                  {block.account.contactName
                                    ? ` · Contact: ${block.account.contactName}`
                                    : ''}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {block.account?.phone && (
                                <a
                                  href={`tel:${block.account.phone.replace(/[^\d+]/g, '')}`}
                                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25"
                                >
                                  <Phone className="h-3.5 w-3.5" />
                                  {block.account.phone}
                                </a>
                              )}
                              {block.account && (
                                <a
                                  href={buildMapsUrl(block.account)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs text-sky-300 hover:bg-slate-700"
                                >
                                  <MapPin className="h-3.5 w-3.5" />
                                  Map
                                </a>
                              )}
                            </div>
                          </div>

                          {block.purpose && (
                            <div className="rounded-xl bg-slate-950/70 px-3 py-2">
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                Purpose
                              </p>
                              <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-200">
                                {block.purpose}
                              </p>
                            </div>
                          )}

                          {block.outcomeNotes && (
                            <div className="rounded-xl bg-emerald-950/25 px-3 py-2">
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400/80">
                                Outcome / CRM Notes
                              </p>
                              <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-200">
                                {block.outcomeNotes}
                              </p>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {slot.requiresContactPrior && (
                              <button
                                type="button"
                                onClick={() =>
                                  quickUpdateMutation.mutate({
                                    blockId: block.id,
                                    patch: { contactedPrior: !block.contactedPrior },
                                  })
                                }
                                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                                  block.contactedPrior
                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                    : 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                                }`}
                              >
                                <PhoneCall className="h-3.5 w-3.5" />
                                {block.contactedPrior ? 'Contacted Prior ✓' : 'Mark Contacted Prior'}
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                quickUpdateMutation.mutate({
                                  blockId: block.id,
                                  patch: { completed: !block.completed },
                                })
                              }
                              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                                block.completed
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                  : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600'
                              }`}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {block.completed ? 'Completed ✓' : 'Mark Done'}
                            </button>

                            <button
                              type="button"
                              disabled={syncCalendarMutation.isPending}
                              onClick={() => syncCalendarMutation.mutate(block.id)}
                              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                                block.googleEventId
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                  : 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                              }`}
                            >
                              {block.googleEventId ? (
                                <CalendarCheck2 className="h-3.5 w-3.5" />
                              ) : (
                                <CalendarPlus className="h-3.5 w-3.5" />
                              )}
                              {block.googleEventId ? 'Update Calendar' : 'Sync Calendar'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Desktop Persistent Master Accounts Side Panel */}
      <aside className="hidden h-full w-80 shrink-0 lg:block xl:w-96">
        {accountsPanelContent}
      </aside>

      {/* Mobile Slide-Over Master Accounts Drawer */}
      {mobileAccountsOpen && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-xs lg:hidden">
          <button
            type="button"
            aria-label="Close accounts drawer"
            className="flex-1"
            onClick={() => setMobileAccountsOpen(false)}
          />
          <div className="h-full w-80 max-w-[88vw] safe-top safe-bottom">
            {accountsPanelContent}
          </div>
        </div>
      )}

      {/* Slot Detail / Purpose Editor Modal */}
      {editingSlot && (
        <SlotEditorModal
          planDate={editingSlot.planDate}
          slotKey={editingSlot.slotKey}
          existingBlock={activeModalBlock}
          accounts={accounts}
          saving={upsertBlockMutation.isPending || deleteBlockMutation.isPending}
          syncingCalendar={syncCalendarMutation.isPending}
          calendarError={calendarError}
          onClose={() => {
            setEditingSlot(null);
            setCalendarError(null);
          }}
          onSave={(payload) => {
            upsertBlockMutation.mutate({
              planDate: editingSlot.planDate,
              slotKey: editingSlot.slotKey,
              ...payload,
            });
          }}
          onSyncCalendar={
            isExistingModalBlock && activeModalBlock
              ? (blockId) => syncCalendarMutation.mutate(blockId)
              : undefined
          }
          onDelete={
            isExistingModalBlock && activeModalBlock
              ? (blockId) => deleteBlockMutation.mutate(blockId)
              : undefined
          }
        />
      )}
    </div>
  );
}
