import { extractText, getDocumentProxy } from 'unpdf';

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.sql',
  '.log',
]);

export function isSupportedDocument(filename: string, mimeType: string): boolean {
  const lowerMime = (mimeType || '').toLowerCase();
  if (
    lowerMime === 'application/pdf' ||
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/csv'
  ) {
    return true;
  }
  const dot = filename.lastIndexOf('.');
  if (dot === -1) return false;
  const ext = filename.slice(dot).toLowerCase();
  return ext === '.pdf' || TEXT_EXTENSIONS.has(ext);
}

export async function extractDocumentText(
  buffer: Buffer,
  filename: string,
  mimeType: string
): Promise<string> {
  const isPdf =
    mimeType.toLowerCase().includes('pdf') || filename.toLowerCase().endsWith('.pdf');

  if (isPdf) {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text } = await extractText(pdf, { mergePages: true });
    return (text ?? '').replace(/\u0000/g, '').trim();
  }

  return buffer.toString('utf8').replace(/\u0000/g, '').trim();
}

export function chunkText(
  text: string,
  maxChars: number = 1200,
  overlapChars: number = 150
): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const chunks: string[] = [];
  let start = 0;

  while (start < cleaned.length) {
    let end = Math.min(start + maxChars, cleaned.length);
    if (end < cleaned.length) {
      // Prefer breaking on paragraph or newline or sentence boundary
      const paraBreak = cleaned.lastIndexOf('\n\n', end);
      const lineBreak = cleaned.lastIndexOf('\n', end);
      const sentenceBreak = cleaned.lastIndexOf('. ', end);
      const minAcceptable = start + Math.floor(maxChars * 0.55);

      if (paraBreak >= minAcceptable) end = paraBreak + 2;
      else if (lineBreak >= minAcceptable) end = lineBreak + 1;
      else if (sentenceBreak >= minAcceptable) end = sentenceBreak + 2;
    }

    const piece = cleaned.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= cleaned.length) break;
    start = Math.max(end - overlapChars, start + 1);
  }

  return chunks;
}
