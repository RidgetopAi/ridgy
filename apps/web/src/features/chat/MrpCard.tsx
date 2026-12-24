import { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bookmark, BookmarkCheck, Cpu, Download, Sparkles, StickyNote, X } from 'lucide-react';
import type { Mrp, MrpAttachment } from '@ridgy/shared';
import { InlineReportCard } from '../reports/InlineReportCard';

interface MrpCardProps {
  mrp: Mrp;
  onToggleSave?: (mrp: Mrp) => void;
  onSaveNote?: (mrp: Mrp, note: string | null) => void;
  threadBadge?: string;
  onOpenThread?: () => void;
}

export function MrpCard({
  mrp,
  onToggleSave,
  onSaveNote,
  threadBadge,
  onOpenThread,
}: MrpCardProps) {
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(mrp.savedNote ?? '');
  const [lightboxImg, setLightboxImg] = useState<MrpAttachment | null>(null);

  useEffect(() => {
    if (!lightboxImg) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImg(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImg]);

  function commitNote() {
    onSaveNote?.(mrp, noteDraft.trim() || null);
    setEditingNote(false);
  }

  return (
    <article
      className={`rounded-2xl border transition ${
        mrp.saved
          ? 'border-amber-500/40 bg-slate-900/75'
          : 'border-slate-800/80 bg-slate-900/45'
      }`}
    >
      {/* User Prompt */}
      <div className="flex items-start justify-between gap-3 border-b border-slate-800/60 px-4 py-3">
        <div className="min-w-0 flex-1">
          {threadBadge && (
            <button
              type="button"
              onClick={onOpenThread}
              className="mb-1.5 inline-flex items-center rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-slate-700"
            >
              {threadBadge}
            </button>
          )}
          <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-slate-100">{mrp.userText}</p>

          {mrp.attachments && mrp.attachments.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {mrp.attachments.map((att) => (
                <button
                  key={att.id}
                  type="button"
                  onClick={() => setLightboxImg(att)}
                  className="group relative overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950 transition hover:border-sky-400/70 focus:outline-none focus:ring-2 focus:ring-sky-400"
                  title={`View ${att.filename}`}
                >
                  <img
                    src={att.url}
                    alt={att.filename}
                    loading="lazy"
                    className="h-24 w-24 object-cover transition group-hover:scale-105 sm:h-28 sm:w-28"
                  />
                  <span className="absolute inset-x-0 bottom-0 truncate bg-slate-950/75 px-1.5 py-0.5 text-[10px] text-slate-200">
                    {att.filename}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              mrp.modelTier === 'neon'
                ? 'bg-fuchsia-500/15 text-fuchsia-300 ring-1 ring-fuchsia-500/30'
                : 'bg-sky-500/10 text-sky-300 ring-1 ring-sky-500/20'
            }`}
            title={mrp.model ?? mrp.modelTier}
          >
            {mrp.modelTier === 'neon' ? (
              <Sparkles className="h-3 w-3" />
            ) : (
              <Cpu className="h-3 w-3" />
            )}
            {mrp.modelTier === 'neon'
              ? 'Neon'
              : mrp.model?.includes('hydrogen')
                ? 'Hydrogen'
                : 'Helium'}
          </span>

          {onToggleSave && (
            <button
              type="button"
              onClick={() => onToggleSave(mrp)}
              title={mrp.saved ? 'Unsave MRP' : 'Save / Pin MRP'}
              className={`rounded-lg p-1.5 transition ${
                mrp.saved
                  ? 'text-amber-400 hover:bg-amber-500/10'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              {mrp.saved ? (
                <BookmarkCheck className="h-4 w-4" />
              ) : (
                <Bookmark className="h-4 w-4" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Assistant Response + Inline Reports */}
      <div className="px-4 py-3.5">
        <div className="ridgy-md text-base text-slate-200">
          <Markdown remarkPlugins={[remarkGfm]}>{mrp.assistantText}</Markdown>
        </div>

        {mrp.reports.map((report) => (
          <InlineReportCard key={report.id} report={report} />
        ))}

        {/* Optional saved note */}
        {mrp.saved && onSaveNote && (
          <div className="mt-3 border-t border-slate-800/70 pt-2.5">
            {editingNote ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && commitNote()}
                  placeholder="Add a note to this saved MRP…"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={commitNote}
                  className="rounded-lg bg-amber-500/20 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/30"
                >
                  Save
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setNoteDraft(mrp.savedNote ?? '');
                  setEditingNote(true);
                }}
                className="flex items-center gap-1.5 text-sm text-amber-300/80 hover:text-amber-300"
              >
                <StickyNote className="h-3.5 w-3.5" />
                {mrp.savedNote ? mrp.savedNote : 'Add note…'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Full-screen image lightbox */}
      {lightboxImg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4 backdrop-blur-sm"
          onClick={() => setLightboxImg(null)}
        >
          <div
            className="relative flex max-h-[92vh] max-w-[92vw] flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex w-full items-center justify-between gap-4 text-xs text-slate-300">
              <span className="truncate font-medium">{lightboxImg.filename}</span>
              <div className="flex items-center gap-2">
                <a
                  href={lightboxImg.url}
                  download={lightboxImg.filename}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxImg(null)}
                  className="rounded-lg bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700"
                  title="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <img
              src={lightboxImg.url}
              alt={lightboxImg.filename}
              className="max-h-[82vh] max-w-full rounded-xl border border-slate-800 object-contain shadow-2xl"
            />
          </div>
        </div>
      )}
    </article>
  );
}
