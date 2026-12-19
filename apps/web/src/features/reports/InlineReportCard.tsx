import { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDown,
  FileText,
  Maximize2,
  X,
} from 'lucide-react';
import type { InlineReport } from '@ridgy/shared';
import { useUiStore } from '../../state/uiStore';
import { exportReportAsPdf } from './exportPdf';

interface InlineReportCardProps {
  report: InlineReport;
  defaultOpen?: boolean;
}

export function InlineReportCard({ report, defaultOpen = true }: InlineReportCardProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);
  const setFullscreenReport = useUiStore((s) => s.setFullscreenReport);

  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(report.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard blocked
    }
  }

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-sky-500/30 bg-slate-950/90 shadow-md">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/70 px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {open ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-sky-400" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-sky-400" />
          )}
          <FileText className="h-4 w-4 shrink-0 text-sky-400" />
          <span className="truncate text-base font-semibold text-slate-100">{report.title}</span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => exportReportAsPdf(report)}
            title="Export PDF"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <FileDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={copyMarkdown}
            title="Copy Markdown"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setFullscreenReport(report)}
            title="Expand Report"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {open && (
        <div className="ridgy-md max-h-[32rem] overflow-y-auto px-4 py-3.5 text-base text-slate-200">
          <Markdown remarkPlugins={[remarkGfm]}>{report.markdown}</Markdown>
        </div>
      )}
    </div>
  );
}

export function FullscreenReportModal() {
  const report = useUiStore((s) => s.fullscreenReport);
  const setFullscreenReport = useUiStore((s) => s.setFullscreenReport);
  const [copied, setCopied] = useState(false);

  if (!report) return null;

  async function copyMarkdown() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950/95 backdrop-blur safe-top safe-bottom">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-5 w-5 shrink-0 text-sky-400" />
          <h2 className="truncate text-base font-semibold text-white">{report.title}</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => exportReportAsPdf(report)}
            className="flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25"
          >
            <FileDown className="h-3.5 w-3.5" />
            Export PDF
          </button>
          <button
            type="button"
            onClick={copyMarkdown}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy MD'}
          </button>
          <button
            type="button"
            onClick={() => setFullscreenReport(null)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="ridgy-md mx-auto w-full max-w-3xl flex-1 overflow-y-auto px-5 py-6 text-base text-slate-200">
        <Markdown remarkPlugins={[remarkGfm]}>{report.markdown}</Markdown>
      </div>
    </div>
  );
}
