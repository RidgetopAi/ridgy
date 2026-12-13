import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  THREAD_DOMAINS,
  type DocumentDetail,
  type DocumentSearchHit,
  type ThreadDomain,
} from '@ridgy/shared';
import { api } from '../../api/client';
import { useUiStore } from '../../state/uiStore';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DocsView() {
  const token = useUiStore((s) => s.token)!;
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [domain, setDomain] = useState<ThreadDomain>('work');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<DocumentSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<DocumentDetail | null>(null);
  const [previewMode, setPreviewMode] = useState<'original' | 'text'>('original');

  const docsQuery = useQuery({
    queryKey: ['docs'],
    queryFn: () => api.listDocs(token),
  });

  const uploadMutation = useMutation({
    mutationFn: (file: File) => api.uploadDoc(token, file, { domain }),
    onSuccess: () => {
      setUploadError(null);
      void queryClient.invalidateQueries({ queryKey: ['docs'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err) => {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (docId: string) => api.deleteDoc(token, docId),
    onSuccess: (_, docId) => {
      if (previewDoc?.id === docId) setPreviewDoc(null);
      void queryClient.invalidateQueries({ queryKey: ['docs'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    uploadMutation.mutate(file);
    e.target.value = '';
  }

  async function handleSearch(e: FormEvent) {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    setSearching(true);
    try {
      const { hits } = await api.searchDocs(token, q);
      setSearchHits(hits);
    } catch {
      setSearchHits([]);
    } finally {
      setSearching(false);
    }
  }

  async function openPreview(docId: string) {
    try {
      const { document } = await api.getDoc(token, docId);
      setPreviewMode(
        document.hasOriginalFile &&
          document.fileUrl &&
          document.mimeType.toLowerCase().startsWith('application/pdf')
          ? 'original'
          : 'text'
      );
      setPreviewDoc(document);
    } catch {
      // ignore
    }
  }

  const docs = docsQuery.data?.documents ?? [];

  return (
    <div className="flex-1 overflow-y-auto px-3 py-5 sm:px-6">
      <div className="mx-auto w-full max-w-3xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">Docs & Files</h2>
            <p className="text-xs text-slate-400">
              Upload PDFs, price sheets, CSVs, or notes — Ridgy indexes and searches them in chat &
              reports.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={domain}
              onChange={(e) => setDomain(e.target.value as ThreadDomain)}
              className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs capitalize text-slate-200 focus:border-sky-400 focus:outline-none"
            >
              {THREAD_DOMAINS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md,.markdown,.csv,.tsv,.json,.yaml,.yml,.html,.ts,.js,.py,.sql"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploadMutation.isPending}
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
            >
              {uploadMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {uploadMutation.isPending ? 'Indexing…' : 'Upload File'}
            </button>
          </div>
        </div>

        {uploadError && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
            {uploadError}
          </div>
        )}

        {/* Hybrid Search Box */}
        <form onSubmit={handleSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search inside your uploaded PDFs, price sheets, and notes…"
              className="w-full rounded-xl border border-slate-700 bg-slate-900 py-2 pl-9 pr-3 text-sm text-white placeholder-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            {searching ? 'Searching…' : 'Search'}
          </button>
          {searchHits && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchHits(null);
              }}
              className="rounded-xl border border-slate-800 px-3 py-2 text-xs text-slate-400 hover:text-white"
            >
              Clear
            </button>
          )}
        </form>

        {/* Search Results */}
        {searchHits && (
          <div className="space-y-2 rounded-2xl border border-sky-500/30 bg-slate-900/70 p-4">
            <p className="text-xs font-semibold text-sky-300">
              {searchHits.length} matching excerpt{searchHits.length === 1 ? '' : 's'}
            </p>
            {searchHits.length === 0 ? (
              <p className="text-xs text-slate-400">No matches found in uploaded documents.</p>
            ) : (
              searchHits.map((hit) => (
                <div
                  key={hit.chunkId}
                  className="rounded-xl border border-slate-800 bg-slate-950/80 p-3"
                >
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="font-medium text-slate-200">
                      {hit.documentTitle} ({hit.filename})
                    </span>
                    <span>score {hit.score}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
                    {hit.content}
                  </p>
                </div>
              ))
            )}
          </div>
        )}

        {/* Document List */}
        {docsQuery.isLoading ? (
          <div className="flex justify-center py-10 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : docs.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-8 text-center">
            <FileText className="mx-auto mb-2 h-6 w-6 text-slate-500" />
            <p className="text-sm text-slate-300">No documents uploaded yet.</p>
            <p className="mt-1 text-xs text-slate-500">
              Upload a PDF, CSV price sheet, or Markdown note — Ridgy will index it for instant
              lookup in chat.
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {docs.map((doc) => (
              <li
                key={doc.id}
                className="flex items-center justify-between gap-3 rounded-2xl border border-slate-800/80 bg-slate-900/55 px-4 py-3"
              >
                <button
                  type="button"
                  onClick={() => void openPreview(doc.id)}
                  className="flex min-w-0 flex-1 items-start gap-3 text-left"
                >
                  <FileText className="mt-0.5 h-5 w-5 shrink-0 text-sky-400" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-100">{doc.title}</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {doc.filename} · {formatBytes(doc.sizeBytes)} · {doc.chunkCount} chunk
                      {doc.chunkCount === 1 ? '' : 's'} ·{' '}
                      <span className="capitalize text-sky-300">{doc.domain}</span>
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => deleteMutation.mutate(doc.id)}
                  title="Delete document"
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Document Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-950/95 backdrop-blur safe-top safe-bottom">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-sm font-semibold text-white">{previewDoc.title}</h3>
              <p className="truncate text-[11px] text-slate-400">
                {previewDoc.filename} · {formatBytes(previewDoc.sizeBytes)} ·{' '}
                {previewDoc.charCount.toLocaleString()} chars
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              {previewDoc.hasOriginalFile &&
                previewDoc.fileUrl &&
                previewDoc.mimeType.toLowerCase().startsWith('application/pdf') && (
                  <div className="flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPreviewMode('original')}
                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                        previewMode === 'original'
                          ? 'bg-sky-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Original PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewMode('text')}
                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                        previewMode === 'text'
                          ? 'bg-sky-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Agent Text
                    </button>
                  </div>
                )}

              {previewDoc.hasOriginalFile && previewDoc.fileUrl && (
                <>
                  <a
                    href={previewDoc.fileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open original file in new tab"
                    className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Open</span>
                  </a>
                  <a
                    href={`${previewDoc.fileUrl}&download=1`}
                    download={previewDoc.filename}
                    title="Download original file"
                    className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Download</span>
                  </a>
                </>
              )}

              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {previewMode === 'original' && previewDoc.hasOriginalFile && previewDoc.fileUrl ? (
            <iframe
              src={previewDoc.fileUrl}
              title={previewDoc.title}
              className="h-full w-full flex-1 border-0 bg-white"
            />
          ) : (
            <div className="flex-1 overflow-y-auto">
              {!previewDoc.hasOriginalFile && (
                <div className="mx-auto mt-4 max-w-3xl px-5">
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[11px] text-amber-200">
                    This document was uploaded before original file storage was enabled. Re-upload it
                    to store and view the original formatted file in S3.
                  </div>
                </div>
              )}
              <pre
                className={`mx-auto w-full max-w-3xl whitespace-pre-wrap px-5 py-5 text-xs leading-relaxed text-slate-200 ${
                  /\.(csv|tsv|json|ya?ml|sql|ts|js|py)$/i.test(previewDoc.filename)
                    ? 'font-mono'
                    : 'font-sans'
                }`}
              >
                {previewDoc.contentText}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
