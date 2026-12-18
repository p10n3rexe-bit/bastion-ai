import { fromBuffer, type Entry, type ZipFile } from 'yauzl';
import { SaxesParser } from 'saxes';

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawingNamespace = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const entryLimit = 1024 * 1024;
const textLimit = 96000;

function unzip(data: Buffer) {
  return new Promise<ZipFile>((resolve,reject) => {
    fromBuffer(data,{ lazyEntries:true, validateEntrySizes:true, strictFileNames:true },
      (error,zip) => error || !zip ? reject(new Error('invalid_office_zip')) : resolve(zip));
  });
}
function readEntry(zip: ZipFile, entry: Entry) {
  return new Promise<Buffer>((resolve,reject) => {
    if (entry.uncompressedSize > entryLimit) { reject(new Error('office_entry_limit')); return; }
    zip.openReadStream(entry,(error,stream) => {
      if (error || !stream) { reject(new Error('invalid_office_entry')); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data',(chunk: Buffer) => {
        size += chunk.length;
        if (size > entryLimit) stream.destroy(new Error('office_entry_limit'));
        else chunks.push(chunk);
      });
      stream.once('error',reject);
      stream.once('end',() => resolve(Buffer.concat(chunks)));
    });
  });
}
function plainXml(bytes: Buffer, namespace: string) {
  const parser = new SaxesParser({ xmlns: true });
  const result: string[] = [];
  let inText = false;
  parser.on('doctype',() => { throw new Error('office_doctype_forbidden'); });
  parser.on('opentag',tag => {
    if (tag.uri === namespace && tag.local === 't') inText = true;
    if (tag.uri === namespace && ['br','tab'].includes(tag.local)) result.push(tag.local === 'br' ? '\n' : ' ');
  });
  parser.on('text',part => { if (inText) result.push(part); });
  parser.on('closetag',tag => {
    if (tag.uri === namespace && tag.local === 't') inText = false;
    if (tag.uri === namespace && tag.local === 'p') result.push('\n');
  });
  parser.write(new TextDecoder('utf-8',{ fatal:true }).decode(bytes)).close();
  return result.join('').trim();
}

export async function officeText(data: Buffer, extension: '.docx' | '.pptx', signal: AbortSignal) {
  const zip = await unzip(data);
  const files = new Map<number,string>();
  const isDoc = extension === '.docx';
  let total = 0;
  try {
    await new Promise<void>((resolve,reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) { abort(); return; }
      signal.addEventListener('abort',abort,{ once:true });
      zip.once('error',error => {
        signal.removeEventListener('abort',abort);
        reject(error);
      });
      zip.once('end',() => { signal.removeEventListener('abort',abort); resolve(); });
      if (zip.entryCount > 3000) {
        signal.removeEventListener('abort',abort);
        reject(new Error('office_entry_count'));
        return;
      }
      zip.on('entry',entry => {
        const match = /^ppt\/slides\/slide([1-9]\d{0,3})\.xml$/.exec(entry.fileName);
        const index = isDoc && entry.fileName === 'word/document.xml' ? 1 : !isDoc && match ? Number(match[1]) : 0;
        if (!index) { zip.readEntry(); return; }
        void (async () => {
          signal.throwIfAborted();
          if (files.has(index) || files.size >= 80 || total + entry.uncompressedSize > 6 * entryLimit) {
            throw new Error('office_limit');
          }
          total += entry.uncompressedSize;
          files.set(index,plainXml(await readEntry(zip,entry),isDoc ? wordNamespace : drawingNamespace));
          signal.throwIfAborted();
          zip.readEntry();
        })().catch(error => {
          signal.removeEventListener('abort',abort);
          reject(error);
        });
      });
      zip.readEntry();
    });
  } finally { zip.close(); }
  const text = [...files].sort(([a],[b]) => a-b).map(([index,body]) => isDoc ? body : '[Slide ' + index + ']\n' + body).join('\n\n').trim();
  if (!text || text.length > textLimit) throw new Error('office_text_limit');
  return text;
}
