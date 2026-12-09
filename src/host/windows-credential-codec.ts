import { spawn } from 'node:child_process';
import path from 'node:path';

type Mode = 'protect' | 'unprotect';

export async function dpapi(mode: Mode, value: string): Promise<string> {
  if (process.platform !== 'win32') throw Error('此平台未启用密钥落盘，请使用宿主环境凭据');
  const executable = path.join(
    process.env.SystemRoot || 'C:/Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );
  const script = [
    "$ErrorActionPreference='Stop'",
    "[void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')",
    '$data=[Console]::In.ReadToEnd()',
    mode === 'protect'
      ? '$bytes=[Convert]::FromBase64String($data);[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))'
      : '$bytes=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($data),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write([Convert]::ToBase64String($bytes))',
  ].join(';');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 10000,
      env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        SystemDrive: process.env.SystemDrive,
        ProgramData: process.env.ProgramData,
        ProgramFiles: process.env.ProgramFiles,
        Path: path.dirname(executable) + ';' + path.join(process.env.SystemRoot || 'C:/Windows', 'System32'),
        USERPROFILE: process.env.USERPROFILE,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        APPDATA: process.env.APPDATA,
      },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = () => reject(Error('Windows 用户凭据保护失败，请检查当前登录用户'));
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) child.kill();
      else chunks.push(chunk);
    });
    child.on('close', (code) => {
      if (code !== 0 || size === 0 || size > 65536) fail();
      else {
        const text = Buffer.concat(chunks).toString('ascii');
        resolve(mode === 'protect' ? text : Buffer.from(text,'base64').toString('utf8'));
      }
      for (const chunk of chunks) chunk.fill(0);
    });
    // Pipes stay ASCII even when the host has no Windows console. DPAPI protects the original UTF-8 bytes.
    child.stdin.end(mode === 'protect' ? Buffer.from(value,'utf8').toString('base64') : value, 'ascii');
  });
}
