import { useMemo, useState, type FormEvent } from 'react';
import {
  CalendarCheck2,
  CalendarPlus,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  MapPin,
  Phone,
  PhoneCall,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  PLANNER_SLOTS,
  type AccountItem,
  type PlannerBlockItem,
  type PlannerSlotKey,
} from '@ridgy/shared';

interface SlotEditorModalProps {
  planDate: string;
  slotKey: PlannerSlotKey;
  existingBlock: PlannerBlockItem | null;
  accounts: AccountItem[];
  saving: boolean;
  syncingCalendar: boolean;
  calendarError: string | null;
  onClose: () => void;
  onSave: (payload: {
    accountId: string | null;
    title: string;
    customStartTime: string | null;
    customEndTime: string | null;
    purpose: string | null;
    outcomeNotes: string | null;
    contactedPrior: boolean;
    completed: boolean;
    syncToCalendar?: boolean;
  }) => void;
  onSyncCalendar?: (blockId: string) => void;
  onDelete?: (blockId: string) => void;
}

function formatDateHeading(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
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

export function SlotEditorModal({
  planDate,
  slotKey,
  existingBlock,
  accounts,
  saving,
  syncingCalendar,
  calendarError,
  onClose,
  onSave,
  onSyncCalendar,
  onDelete,
}: SlotEditorModalProps) {
  const slotDef = PLANNER_SLOTS.find((s) => s.key === slotKey)!;

  const [accountId, setAccountId] = useState<string | null>(existingBlock?.accountId ?? null);
  const [accountSearch, setAccountSearch] = useState('');
  const [title, setTitle] = useState(existingBlock?.title ?? '');
  const [customStartTime, setCustomStartTime] = useState(existingBlock?.customStartTime ?? '');
  const [customEndTime, setCustomEndTime] = useState(existingBlock?.customEndTime ?? '');
  const [purpose, setPurpose] = useState(existingBlock?.purpose ?? '');
  const [outcomeNotes, setOutcomeNotes] = useState(existingBlock?.outcomeNotes ?? '');
  const [contactedPrior, setContactedPrior] = useState(existingBlock?.contactedPrior ?? false);
  const [completed, setCompleted] = useState(existingBlock?.completed ?? false);
  const [syncOnSave, setSyncOnSave] = useState(false);

  const selectedAccount = useMemo(
    () => (accountId ? accounts.find((a) => a.id === accountId) ?? null : null),
    [accountId, accounts]
  );

  const filteredAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    if (!q) return accounts.slice(0, 60);
    return accounts
      .filter((a) =>
        `${a.name} ${a.dbaName ?? ''} ${a.city ?? ''} ${a.contactName ?? ''} ${a.accountCode}`
          .toLowerCase()
          .includes(q)
      )
      .slice(0, 60);
  }, [accounts, accountSearch]);

  function handleSelectAccount(acc: AccountItem | null) {
    setAccountId(acc ? acc.id : null);
    if (acc) {
      setTitle(acc.dbaName || acc.name);
      setAccountSearch('');
    }
  }

  function appendQuickPurpose(chip: string) {
    setPurpose((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return chip;
      if (trimmed.toLowerCase().includes(chip.toLowerCase())) return prev;
      return `${trimmed}\n• ${chip}`;
    });
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const resolvedTitle =
      title.trim() ||
      (selectedAccount ? selectedAccount.dbaName || selectedAccount.name : slotDef.shortLabel);
    onSave({
      accountId,
      title: resolvedTitle,
      customStartTime: customStartTime.trim() || null,
      customEndTime: customEndTime.trim() || null,
      purpose: purpose.trim() || null,
      outcomeNotes: outcomeNotes.trim() || null,
      contactedPrior,
      completed,
      syncToCalendar: syncOnSave || undefined,
    });
  }

  const displayAccount = selectedAccount ?? existingBlock?.account ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-xs sm:p-5"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-slate-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3.5 sm:px-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-sky-400">
              {formatDateHeading(planDate)} · {slotDef.timeLabel}
            </p>
            <h3 className="mt-0.5 text-base font-semibold text-white">{slotDef.label}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          {/* Playbook Hint */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-900/60 px-3 py-2 text-xs leading-relaxed text-slate-400">
            <span className="font-semibold text-slate-300">Standard Playbook: </span>
            {slotDef.standardPurpose}
          </div>

          {/* Account Picker or Freeform */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
              Account (from Master List) or Custom Entry
            </label>

            {displayAccount ? (
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white">
                      {displayAccount.dbaName || displayAccount.name}
                    </p>
                    {displayAccount.dbaName && (
                      <p className="text-xs text-slate-400">{displayAccount.name}</p>
                    )}
                    <p className="mt-0.5 text-xs text-slate-300">
                      {[displayAccount.address, displayAccount.city, displayAccount.state]
                        .filter(Boolean)
                        .join(', ')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectAccount(null)}
                    className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Change
                  </button>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
                  {displayAccount.contactName && (
                    <span className="rounded-md bg-slate-900/80 px-2 py-1 text-slate-200">
                      Contact: <strong>{displayAccount.contactName}</strong>
                    </span>
                  )}
                  {displayAccount.phone && (
                    <a
                      href={`tel:${displayAccount.phone.replace(/[^\d+]/g, '')}`}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 font-medium text-emerald-300 hover:bg-emerald-500/25"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      {displayAccount.phone}
                    </a>
                  )}
                  <a
                    href={buildMapsUrl(displayAccount)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-sky-300 hover:bg-slate-700"
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    Directions
                  </a>
                  {displayAccount.creditLine !== null && (
                    <span className="rounded-md bg-slate-900/80 px-2 py-1 text-slate-400">
                      CL: ${displayAccount.creditLine.toLocaleString()}
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {accounts.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
                      <input
                        type="text"
                        value={accountSearch}
                        onChange={(e) => setAccountSearch(e.target.value)}
                        placeholder="Search Master Account List by name, city, or contact…"
                        className="w-full rounded-xl border border-slate-700 bg-slate-900 py-2 pl-8 pr-3 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
                      />
                    </div>
                    {accountSearch.trim() && (
                      <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-800 bg-slate-900/95 divide-y divide-slate-800/70">
                        {filteredAccounts.length === 0 ? (
                          <p className="px-3 py-2 text-xs text-slate-500">No matching accounts.</p>
                        ) : (
                          filteredAccounts.map((acc) => (
                            <button
                              key={acc.id}
                              type="button"
                              onClick={() => handleSelectAccount(acc)}
                              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-800"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium text-slate-100">
                                  {acc.dbaName || acc.name}
                                </p>
                                <p className="truncate text-[11px] text-slate-400">
                                  {[acc.city, acc.state].filter(Boolean).join(', ')}
                                  {acc.contactName ? ` · ${acc.contactName}` : ''}
                                </p>
                              </div>
                              {acc.creditLine !== null && (
                                <span className="shrink-0 text-[11px] text-slate-400">
                                  ${acc.creditLine.toLocaleString()}
                                </span>
                              )}
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title (auto-filled from account, or type custom block title…)"
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>

          {/* Custom Time Override */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-400">
                <Clock className="h-3.5 w-3.5" />
                Custom Start (optional)
              </label>
              <input
                type="text"
                value={customStartTime}
                onChange={(e) => setCustomStartTime(e.target.value)}
                placeholder={slotDef.defaultStartTime}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-400">
                <Clock className="h-3.5 w-3.5" />
                Custom End (optional)
              </label>
              <input
                type="text"
                value={customEndTime}
                onChange={(e) => setCustomEndTime(e.target.value)}
                placeholder={slotDef.defaultEndTime}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Purpose Notes + Quick Chips */}
          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
              Purpose / Visit Objectives
            </label>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {slotDef.quickPurposeChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => appendQuickPurpose(chip)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-300 transition hover:border-sky-500/50 hover:text-sky-200"
                >
                  + {chip}
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="What is the specific purpose of this stop? (displays, sundries, PK training, quote follow-up…)"
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-base leading-relaxed text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>

          {/* Outcome / CRM Notes */}
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-slate-400">
              Outcome / Parking-Lot CRM & ACTIVITIES Notes
            </label>
            <textarea
              rows={2}
              value={outcomeNotes}
              onChange={(e) => setOutcomeNotes(e.target.value)}
              placeholder="What happened? Orders, next meeting booked, follow-ups to log in CRM…"
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-base leading-relaxed text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>

          {/* Checkboxes */}
          <div className="flex flex-wrap items-center gap-3">
            {slotDef.requiresContactPrior && (
              <button
                type="button"
                onClick={() => setContactedPrior((v) => !v)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  contactedPrior
                    ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                    : 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                }`}
              >
                <PhoneCall className="h-4 w-4" />
                {contactedPrior ? 'Contacted Prior ✓' : 'Contact Prior Needed'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setCompleted((v) => !v)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                completed
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600'
              }`}
            >
              <CheckCircle2 className="h-4 w-4" />
              {completed ? 'Completed ✓' : 'Mark Completed'}
            </button>

            {!existingBlock?.googleEventId && (
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={syncOnSave}
                  onChange={(e) => setSyncOnSave(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 accent-sky-500"
                />
                Sync to Google Calendar on save
              </label>
            )}
          </div>

          {/* Google Calendar Sync Row for existing blocks */}
          {existingBlock && onSyncCalendar && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2.5">
              <div className="flex items-center gap-2 text-xs">
                {existingBlock.googleEventId ? (
                  <>
                    <CalendarCheck2 className="h-4 w-4 text-emerald-400" />
                    <span className="text-emerald-300">Synced to Google Calendar</span>
                    {existingBlock.googleEventLink && (
                      <a
                        href={existingBlock.googleEventLink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                      >
                        Open
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </>
                ) : (
                  <>
                    <CalendarPlus className="h-4 w-4 text-slate-400" />
                    <span className="text-slate-400">Not yet on Google Calendar</span>
                  </>
                )}
              </div>
              <button
                type="button"
                disabled={syncingCalendar}
                onClick={() => onSyncCalendar(existingBlock.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
              >
                {syncingCalendar ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CalendarPlus className="h-3.5 w-3.5" />
                )}
                {existingBlock.googleEventId ? 'Update Calendar' : 'Sync to Calendar'}
              </button>
            </div>
          )}

          {calendarError && (
            <p className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {calendarError}
            </p>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-3">
            {existingBlock && onDelete ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => onDelete(existingBlock.id)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Slot
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Block
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
