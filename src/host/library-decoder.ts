import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { FileProblem } from './library-filesystem';
import { libraryDecoderScript } from './library-decoder-script';

export type DecodedDocument = { metadata?: Record<string,string>; text: string; title: string; refs: string[]; images: {name: string; data: string}[] };
export type ArchiveContent = { entries: {name: string; data: string | null}[] };
export class DecoderUnavailable extends FileProblem {}
export class DecoderTimeout extends DecoderUnavailable {}

const decodeDeadlineMs = 15_000;

function workerFailure(error: import('node:child_process').ExecFileException, image: boolean) {
  const what = image ? '本机图片解码' : '本机文档解码';
  if (error.code === 'ENOENT' || error.code === 9009)
    return '本机找不到可运行的 Python，请检查 Python 安装或 DSH_STUDIO_PYTHON 路径';
  if (error.code === 'EACCES' || error.code === 'EPERM') return '系统阻止了 Python 启动，请检查本机运行权限';
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return what + '输出超过安全上限';
  const code = typeof error.code === 'number' ? `（退出码 ${error.code}）` : '';
  return what + '进程异常退出' + code + '，请检查 Python 环境';
}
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
  const deadline = AbortSignal.timeout(decodeDeadlineMs);
  const workerSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  return new Promise<ArchiveContent|DecodedDocument|{mime: string}>((resolve, reject) => {
    const child = execFile(libraryPython(), ['-I','-B','-c',libraryDecoderScript,format], {
      maxBuffer: 26*1024*1024, windowsHide: true, encoding: 'buffer', signal:workerSignal,
    }, (error, output) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const image = /^(raster|thumbnail|wechat-|cover-)/.test(format);
      if (deadline.aborted) {
        reject(new DecoderTimeout(`本机${image ? '图片' : '文档'}解码超过 ${decodeDeadlineMs/1000} 秒，请检查本机负载`));
        return;
      }
      if (error) {
        reject(new DecoderUnavailable(workerFailure(error, image)));
        return;
      }
      try {
        const result = JSON.parse(output.toString('utf8'));
        if (result.error === '图片解码需要安装 Pillow 的 Python 环境')
          throw new DecoderUnavailable('当前 Python 无法加载 Pillow，请在同一 Python 环境安装或修复 Pillow 后重启 Harness');
        if (result.error) throw new FileProblem(result.error);
        resolve(result);
      } catch (e) { reject(e instanceof FileProblem ? e : new DecoderUnavailable('本机解码器未返回有效结果，请检查 Python 环境')); }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(bytes);
  });
}
