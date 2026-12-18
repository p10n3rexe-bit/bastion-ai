import { officeText } from './office.js';
import type { Attachment } from '../../providers/providers.js';

const limit = 8 * 1024 * 1024;
const formats: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf', '.txt': 'text/plain',
  '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export async function downloadFile(
  url: string, name: string, mime: string | undefined, size: number | undefined, signal: AbortSignal,
): Promise<{ document?: Attachment; text?: string; kind: 'image' | 'document' }> {
  const extension = name.slice(name.lastIndexOf('.')).toLowerCase();
  const expected = formats[extension];
  if (!expected || (mime && mime !== expected && mime !== 'application/octet-stream') ||
      (size !== undefined && size > limit)) throw new Error('unsupported_file');
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('download_failed');
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw new Error('file_too_large');
  }
  const chunks: Buffer[] = [];
  let length = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > limit) throw new Error('file_too_large');
      chunks.push(Buffer.from(part.value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = Buffer.concat(chunks);
  if (expected === 'text/plain') {
    if (length > 96_000 || bytes.includes(0)) throw new Error('unsupported_text');
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), kind: 'document' };
  }
  if (extension === '.docx' || extension === '.pptx') {
    return { text: await officeText(bytes,extension,signal),kind:'document' };
  }
  const signature = expected === 'image/png' ? '89504e470d0a1a0a' : expected === 'image/jpeg' ? 'ffd8ff' : '255044462d';
  if (!bytes.toString('hex', 0, signature.length / 2).startsWith(signature)) throw new Error('invalid_file_signature');
  return {
    document: { bytes, mime: expected, name: 'telegram' + extension },
    kind: expected.startsWith('image/') ? 'image' : 'document',
  };
}
