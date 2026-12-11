import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { InlineReport } from '@ridgy/shared';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Exports an InlineReport as a clean, multi-page vector PDF via an isolated
 * print iframe. Because the iframe contains ONLY the static report HTML (none
 * of the SPA's fixed/overflow-hidden containers or UI chrome), every page of
 * long reports paginates cleanly with zero viewport clipping.
 */
export function exportReportAsPdf(report: InlineReport): void {
  const bodyHtml = renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [remarkGfm] }, report.markdown)
  );

  const formattedDate = new Date(report.createdAt).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const safeTitle = escapeHtml(report.title || 'Ridgy Report');
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    @page {
      size: auto;
      margin: 0.65in;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 10.5pt;
      line-height: 1.55;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .report-header {
      border-bottom: 1.5px solid #cbd5e1;
      padding-bottom: 10px;
      margin-bottom: 18px;
    }
    .report-meta {
      font-size: 8.5pt;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #64748b;
    }
    .report-title {
      margin: 4px 0 0;
      font-size: 18pt;
      font-weight: 700;
      line-height: 1.25;
      color: #0f172a;
    }
    .report-body h1 {
      font-size: 14pt;
      font-weight: 700;
      margin: 18px 0 8px;
      color: #0f172a;
      break-after: avoid;
      page-break-after: avoid;
    }
    .report-body h2 {
      font-size: 12pt;
      font-weight: 700;
      margin: 16px 0 6px;
      color: #0f172a;
      break-after: avoid;
      page-break-after: avoid;
    }
    .report-body h3 {
      font-size: 10.5pt;
      font-weight: 700;
      margin: 12px 0 4px;
      color: #1e293b;
      break-after: avoid;
      page-break-after: avoid;
    }
    .report-body p {
      margin: 0 0 8px;
      orphans: 3;
      widows: 3;
    }
    .report-body ul, .report-body ol {
      margin: 0 0 10px;
      padding-left: 20px;
    }
    .report-body li {
      margin: 3px 0;
    }
    .report-body hr {
      border: 0;
      border-top: 1px solid #e2e8f0;
      margin: 14px 0;
    }
    .report-body blockquote {
      margin: 10px 0;
      padding: 6px 12px;
      border-left: 3px solid #0284c7;
      background: #f8fafc;
      color: #334155;
      break-inside: avoid;
    }
    .report-body code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 9pt;
      background: #f1f5f9;
      color: #0f172a;
      padding: 1px 4px;
      border-radius: 3px;
    }
    .report-body pre {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 10px 12px;
      overflow-x: visible;
      white-space: pre-wrap;
      word-break: break-word;
      margin: 10px 0;
      break-inside: avoid;
    }
    .report-body pre code {
      background: transparent;
      padding: 0;
    }
    .report-body table {
      width: 100%;
      border-collapse: collapse;
      margin: 12px 0;
      font-size: 9.5pt;
      page-break-inside: auto;
    }
    .report-body thead {
      display: table-header-group;
    }
    .report-body tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .report-body th, .report-body td {
      border: 1px solid #cbd5e1;
      padding: 6px 8px;
      text-align: left;
      vertical-align: top;
    }
    .report-body th {
      background: #f1f5f9;
      font-weight: 600;
      color: #0f172a;
    }
    .report-body a {
      color: #0284c7;
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <header class="report-header">
    <div class="report-meta">Ridgy Report &middot; ${escapeHtml(formattedDate)}</div>
    <h1 class="report-title">${safeTitle}</h1>
  </header>
  <main class="report-body">${bodyHtml}</main>
</body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument ?? win?.document;
  if (!win || !doc) {
    iframe.remove();
    return;
  }

  const prevTitle = document.title;
  document.title = report.title.replace(/[\\/:*?"<>|]/g, '-').trim() || 'Ridgy Report';

  const cleanup = () => {
    document.title = prevTitle;
    setTimeout(() => iframe.remove(), 500);
  };

  win.addEventListener('afterprint', cleanup, { once: true });

  doc.open();
  doc.write(html);
  doc.close();

  // Trigger print once the isolated document finishes laying out
  setTimeout(() => {
    win.focus();
    win.print();
  }, 150);
}
