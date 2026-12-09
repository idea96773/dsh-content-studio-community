import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { FileProblem } from './library-filesystem';
import { libraryDecoderScript } from './library-decoder-script';

export type DecodedDocument = { metadata?: Record<string,string>; text: string; title: string; refs: string[]; images: {name: string; data: string}[] };
export type ArchiveContent = { entries: {name: string; data: string | null}[] };
export function libraryPython() {
  const configured = process.env.DSH_STUDIO_PYTHON;
  if (configured && path.isAbsolute(configured)) return configured;
  const windows = process.platform === 'win32';
  const runtime = path.join(homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies','python',windows ? 'python.exe' : 'bin/python3');
  return existsSync(runtime) ? runtime : windows ? 'python.exe' : 'python3';
}
export function decodeDocument(format: 'wechat-body' | `wechat-wide:${number}:${number}`, bytes: Buffer, signal?: AbortSignal): Promise<{mime: string; base64: string; width: number; height: number; sourceWidth:number; sourceHeight:number}>;
export function decodeDocument(format: `cover-${'wide'|'square'}:${number}:${number}`, bytes: Buffer, signal?: AbortSignal): Promise<{mime: string; base64: string}>;
export function decodeDocument(format: 'zip', bytes: Buffer, signal?: AbortSignal): Promise<ArchiveContent>;
export function decodeDocument(format: 'raster'|'thumbnail', bytes: Buffer, signal?: AbortSignal): Promise<{mime: string; width: number; height: number; thumbnail?: string}>;
export function decodeDocument(format: 'pdf'|'docx'|'xlsx'|'html'|'html-source', bytes: Buffer, signal?: AbortSignal): Promise<DecodedDocument>;
export async function decodeDocument(format: string, bytes: Buffer, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<ArchiveContent|DecodedDocument|{mime: string}>((resolve, reject) => {
    const child = execFile(libraryPython(), ['-I','-B','-c',libraryDecoderScript,format], {
      timeout: 15000, maxBuffer: 26*1024*1024, windowsHide: true, encoding: 'buffer', signal,
    }, (error, output) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      if (error) { reject(new FileProblem(error.code === 'ENOENT' ? '找不到本机 Python 解码器，可设置 DSH_STUDIO_PYTHON 绝对路径' : '文档解码超时或超出资源上限')); return; }
      try {
        const result = JSON.parse(output.toString('utf8'));
        if (result.error) throw new FileProblem(result.error);
        resolve(result);
      } catch (e) { reject(e instanceof FileProblem ? e : new FileProblem('文档解码器未返回有效结果')); }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(bytes);
  });
}
