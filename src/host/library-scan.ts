import type { Dirent } from 'node:fs';
import { opendir } from 'node:fs/promises';
import path from 'node:path';
import { FileProblem, localFilesystem, scanError } from './library-filesystem';
import { imageTypes } from './library-markdown';
import { digest, documentTypes, importFiles } from './library-import-files';
import { WewriteServiceError } from './service-errors';
import { groupArticleFormats } from './library-article-formats';
import type { LibraryFormatPair } from '../shared/library';

export interface ScannedAsset {
  relativePath: string;
  hash: string;
  mime: string;
  base64: string;
}

export interface ScannedFile {
  metadata?: import('../shared/library').ArticleMetadata;
  sourceKey: string;
  relativePath: string;
  title: string;
  text: string;
  bodyBase64: string;
  bodyHash: string;
  hash: string;
  assets: ScannedAsset[];
  warnings: string[];
}

export interface ScanIssue {
  relativePath: string;
  status: 'unsupported' | 'unreadable';
  message: string;
}

export interface DirectoryGrant { directory: string; device: string; inode: string }
export interface ScanResult {
  grant?: DirectoryGrant;
  sourceName: string;
  files: ScannedFile[];
  issues: ScanIssue[];
  pairs?: LibraryFormatPair[];
}

const MiB = 1024 * 1024;
const portable = (value: string) => value.split(path.sep).join('/');

function surfaceError(error: unknown, fallback: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (error instanceof WewriteServiceError) throw error;
  return error instanceof FileProblem ? error.message : fallback;
}

export async function scanLibraryDirectory(directory: string, signal?: AbortSignal, keepBothFormats = false, expected?: DirectoryGrant): Promise<ScanResult> {
  const fs = await localFilesystem(directory, signal);
  try {
    const stat = await fs.inspect(fs.root);
    const grant = fs.selectedFile || fs.root === path.parse(fs.root).root ? undefined :
      { directory: fs.root, device: String(stat.dev), inode: String(stat.ino) };
    if (expected && (!grant || expected.directory !== grant.directory || expected.device !== grant.device || expected.inode !== grant.inode))
      throw scanError('固定采集目录已更换，请重新选择并授权');
    const scan = await scanFiles(fs, keepBothFormats, signal);
    const after = await fs.inspect(fs.root);
    if (stat.dev !== after.dev || stat.ino !== after.ino) throw scanError('目录已变更，请重新预检');
    return { ...scan, grant };
  } finally {
    fs.close();
  }
}

async function scanFiles(fs: Awaited<ReturnType<typeof localFilesystem>>, keepBothFormats: boolean, signal?: AbortSignal): Promise<ScanResult> {
  const relative = (filename: string) => portable(path.relative(fs.root, filename));
  const files: ScannedFile[] = [];
  const issues: ScanIssue[] = [];
  const documents: string[] = [];
  const imageFiles = new Set<string>();
  let remainingBytes = 32 * MiB;
  let entries = 0;
  const chargeBytes = (size: number) => {
    if (size > remainingBytes) throw scanError('本次读取总量超过 32 MiB，请拆分目录后重试。');
    remainingBytes -= size;
  };
  const countEntries = (n: number) => {
    entries += n;
    if (entries > 2048) throw scanError('目录超过 2048 个文件和子目录，请拆分后重试。');
  };
  const issue = (file: string, status: ScanIssue['status'], message: string) => {
    issues.push({ relativePath: relative(file), status, message });
  };

  async function walk(dir: string) {
    try {
      const before = await fs.inspect(dir);
      if (!before.isDirectory()) throw new FileProblem('目录无法读取');
      const children: Dirent[] = [];
      const handle = await opendir(dir);
      for await (const entry of handle) {
        signal?.throwIfAborted();
        countEntries(1);
        children.push(entry);
      }
      const after = await fs.inspect(dir);
      if (before.ino !== after.ino || before.dev !== after.dev || before.ctimeNs !== after.ctimeNs) {
        throw new FileProblem('扫描时目录已变更，请重试');
      }
      for (const entry of children) {
        signal?.throwIfAborted();
        const target = path.join(dir, entry.name);
        if (entry.isDirectory()) { await walk(target); continue; }
        if (!entry.isFile()) { issue(target, 'unreadable', '已跳过链接或特殊文件'); continue; }
        const ext = path.extname(entry.name).toLowerCase();
        if (documentTypes.has(ext)) documents.push(target);
        else if (imageTypes[ext]) imageFiles.add(target);
        else issue(target, 'unsupported', '此文件格式待支持');
      }
    } catch (error) {
      const message = surfaceError(error, '目录无法读取', signal);
      if (dir === fs.root) throw scanError(message);
      issue(dir, 'unreadable', message);
    }
  }

  if (fs.selectedFile) {
    const file = fs.selectedFile, ext = path.extname(file).toLowerCase();
    if (documentTypes.has(ext)) documents.push(file);
    else if (imageTypes[ext]) imageFiles.add(file);
    else issue(file,'unsupported','此文件格式待支持');
  } else await walk(fs.root);
  await importFiles({root:fs.root, relative, key:digest, read:(name,limit)=>fs.readSnapshot(name,limit,chargeBytes)}, documents, imageFiles, {
    signal, imageMimes: new Map(), charge:chargeBytes, count:countEntries, files, issues, problem:(error,fallback)=>surfaceError(error,fallback,signal),
  });
  signal?.throwIfAborted();
  issues.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const grouped = await groupArticleFormats(files, keepBothFormats, signal);
  return { sourceName: path.basename(fs.root) || path.parse(fs.root).root, ...grouped, issues };
}
