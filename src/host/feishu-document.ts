import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizeFeishuUrl } from '../shared/library';

const execute = promisify(execFile);

export function documentMarkdown(output: string) {
  let raw;
  try { raw = JSON.parse(output.replace(/^\uFEFF/, '').trim()); }
  catch { throw Error('飞书读取结果没有可验证的正文，请改用导出的 Markdown。'); }
  const result = raw?.data ?? raw;
  const body = result?.document?.content ?? result?.markdown ?? result?.content;
  if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > 2 * 1024 * 1024)
    throw Error('飞书正文为空或超过 2 MiB。请导出后分篇导入。');
  if (result?.has_more || result?.truncated || result?.document?.truncated)
    throw Error('飞书只返回了部分正文，请导出完整文档后导入。');
  return body;
}

/** The installed personal-account wrapper checks the profile and enforces read-only commands. */
export async function readPersonalFeishuDocument(link: string, signal: AbortSignal) {
  const uri = normalizeFeishuUrl(link);
  if (!/^\/(wiki|docx?)\//.test(new URL(uri).pathname))
    throw Error('在线拉取支持飞书文档和文档型知识库节点。其他类型请先导出。');
  if (process.platform !== 'win32') throw Error('当前环境请使用从飞书导出的正文。');
  const wrapper = path.join(homedir(), '.codex', 'skills', 'personal-feishu-cli', 'scripts', 'Invoke-PersonalFeishuReadOnly.ps1');
  let output: string;
  try {
    const result = await execute('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',wrapper,
      '-Domain','docs','-CommandTokens','+fetch','--doc',uri,'--doc-format','markdown'],
      { windowsHide: true, signal, timeout: 45000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' });
    output = result.stdout;
  } catch {
    signal.throwIfAborted();
    throw Error('个人飞书读取失败。请检查本机个人飞书登录、文档读取权限和只读工具，也可以导入导出正文。');
  }
  return documentMarkdown(output);
}
