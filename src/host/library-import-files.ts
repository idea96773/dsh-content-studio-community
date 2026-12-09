import { createHash } from 'node:crypto';
import path from 'node:path';
import { decodeDocument } from './library-decoder';
import { articleFields } from './library-article-metadata';
import { FileProblem } from './library-filesystem';
import { decodeBody, imageTarget, imageTypes, readMarkdown } from './library-markdown';
import type { ScannedAsset, ScannedFile, ScanIssue } from './library-scan';

const MiB = 1024 * 1024;
export const documentTypes = new Set(['.md','.markdown','.txt','.html','.htm','.pdf','.docx','.xlsx','.zip']);
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const portable = (value: string) => value.split(path.sep).join('/');
export interface FileSource {
  root: string;
  relative(name: string): string;
  key(name: string): string;
  read(name: string, limit: number): Promise<Buffer>;
}
interface ScanScope {
  signal?: AbortSignal;
  imageMimes: Map<string, string>;
  charge(size: number): void;
  count(n: number): void;
  problem(error: unknown, fallback: string): string;
  files: ScannedFile[];
  issues: ScanIssue[];
}

async function media(pathname: string, data: Buffer, scope: ScanScope): Promise<ScannedAsset> {
  const hash = digest(data);
  let mime = scope.imageMimes.get(hash);
  if (!mime) {
    ({ mime } = await decodeDocument('raster', data, scope.signal));
    scope.imageMimes.set(hash, mime);
  }
  return { relativePath: pathname, hash, mime, base64: data.toString('base64') };
}

async function snapshot(source: FileSource, filename: string, used: Set<string>, scope: ScanScope): Promise<ScannedFile> {
  const ext = path.extname(filename).toLowerCase();
  const origin = source.relative(filename);
  const legacy = ['.md','.markdown','.txt'].includes(ext);
  const html = ext === '.htm' || ext === '.html';
  const bytes = await source.read(filename, (legacy ? 2 : 8) * MiB);
  const rawHash = digest(bytes);
  let text = '', heading = '', refs: string[] = [];
  let attributes: Record<string,string> | undefined;
  const assets: ScannedAsset[] = [], warnings: string[] = [];
  if (legacy) {
    text = decodeBody(bytes);
    if (ext !== '.txt') { const parsed = readMarkdown(text); heading = parsed.heading; refs = [...parsed.references]; }
  } else if (imageTypes[ext]) {
    assets.push(await media(origin, bytes, scope));
    text = '图片：' + path.basename(filename);
  } else {
    const extracted = await decodeDocument(html ? 'html-source' : ext.slice(1) as 'pdf'|'docx'|'xlsx',
      html ? Buffer.from(decodeBody(bytes)) : bytes, scope.signal);
    attributes = extracted.metadata;
    text = extracted.text; heading = extracted.title; refs = extracted.refs;
    scope.charge(Buffer.byteLength(text));
    for (const image of extracted.images) {
      const data = Buffer.from(image.data,'base64'); scope.charge(data.length);
      assets.push(await media(origin + '!/' + image.name, data, scope));
    }
  }
  const seen = new Set<string>(), attached = new Set<string>();
  const localImages = new Map<string,string>();
  for (const ref of refs) {
    scope.signal?.throwIfAborted();
    let label = '';
    try {
      const { target } = imageTarget(source.root, filename, ref);
      label = portable(path.relative(path.dirname(filename), target));
      if (!seen.has(target)) {
        seen.add(target); used.add(target);
        assets.push(await media(source.relative(target), await source.read(target, 8*MiB), scope));
        attached.add(target);
      }
      if (html && attached.has(target)) {
        const encoded = label.split('/').map(part => encodeURIComponent(part)
          .replace(/[()]/gu, c => '%' + c.charCodeAt(0).toString(16))).join('/');
        localImages.set(ref, '![插图](' + encoded + ')');
      }
    } catch (error) {
      const message = scope.problem(error, '图片缺失或无法读取');
      warnings.push((message + (label ? ' · ' + label : '')).slice(0,200));
    }
  }
  if (html) {
    // decodeBody rejects NUL in source documents. Only the HTML decoder can insert these positions.
    text = text.replace(/\x00(\d+)\x00/gu, (_, index: string) => localImages.get(refs[Number(index)]) ?? '[插图]');
    if (Buffer.byteLength(text) > 2 * MiB) throw new FileProblem('提取正文超过 2 MiB');
  }
  const fields = legacy || html ? articleFields(text, attributes) : undefined;
  const originalTitle = fields?.title || heading;
  const metadata = originalTitle && (html || ext === '.md' || ext === '.markdown')
    ? { ...fields?.metadata, originalTitle: originalTitle.slice(0, 256) } : fields?.metadata;
  const body = legacy ? bytes : Buffer.from(text || '图片文档：' + path.basename(filename));
  const bodyHash = digest(body);
  const fingerprint: unknown[] = [bodyHash, assets.map(a=>a.hash), warnings];
  if (!legacy) fingerprint.push(rawHash);
  return { sourceKey: source.key(filename), relativePath: origin, metadata, title: (fields?.title || heading || path.basename(filename, path.extname(filename))).slice(0,256),
    text: text || body.toString(), bodyHash, bodyBase64: body.toString('base64'), hash: digest(JSON.stringify(fingerprint)), assets, warnings };
}

async function archive(parent: FileSource, filename: string, scope: ScanScope) {
  const bytes = await parent.read(filename, 8*MiB);
  const unpacked = await decodeDocument('zip', bytes, scope.signal);
  scope.count(unpacked.entries.length);
  // Virtual directory only. Archive entry names are never opened on the host filesystem.
  const root = path.resolve(parent.root, '.studio-archive');
  const files = new Map<string,Buffer>();
  const docs: string[] = [], images: string[] = [];
  const prefix = parent.relative(filename) + '!/';
  const source: FileSource = {
    root, relative: name => prefix + portable(path.relative(root,name)),
    key: name => digest(JSON.stringify([parent.key(filename),portable(path.relative(root,name))])),
    async read(name, limit) {
      const data = files.get(name);
      if (!data) throw new FileProblem('包内图片缺失');
      if (data.length > limit) throw new FileProblem('包内文件超过大小上限');
      scope.charge(data.length);
      return data;
    },
  };
  for (const entry of unpacked.entries) {
    const virtual = path.join(root,...entry.name.split('/'));
    if (entry.data === null) { scope.issues.push({relativePath:prefix+entry.name,status:'unsupported',message:'压缩包内此格式待支持'}); continue; }
    const bytes = Buffer.from(entry.data,'base64');
    scope.charge(bytes.length);
    files.set(virtual,bytes);
    (imageTypes[path.extname(entry.name).toLowerCase()] ? images : docs).push(virtual);
  }
  await importFiles(source,docs,images,scope);
}

export async function importFiles(source: FileSource, docs: string[], images: Iterable<string>, scope: ScanScope) {
  const used = new Set<string>();
  async function take(name: string) {
    scope.signal?.throwIfAborted();
    try {
      if (path.extname(name).toLowerCase() === '.zip') await archive(source,name,scope);
      else scope.files.push(await snapshot(source,name,used,scope));
    } catch (error) {
      scope.issues.push({relativePath:source.relative(name),status:'unreadable',message:scope.problem(error,'正文无法读取')});
    }
  }
  for (const filename of docs.sort()) await take(filename);
  for (const filename of [...images].sort()) if (!used.has(filename)) await take(filename);
}
