import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** Node's Windows stat omits the offline and recall flags. Query the local OS
 * before opening each file, with one read-only helper per scan. All requests
 * are sequential and paths travel as data through stdin. */
export function windowsFileAttributes(drive: string, signal?: AbortSignal) {
  if (!/^[A-Z]$/u.test(drive)) throw Error('无效的本机盘符');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = [
    `[Console]::WriteLine([int]([IO.DriveInfo]::new('${drive}').DriveType))`,
    'while ($null -ne ($line = [Console]::ReadLine())) {',
    '  try {',
    "    if ($line.StartsWith('short ')) {",
    '      $p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(6)))',
    '      if (!$fso) { $fso = New-Object -ComObject Scripting.FileSystemObject }',
    '      $item = if ($fso.FolderExists($p)) { $fso.GetFolder($p) } else { $fso.GetFile($p) }',
    '      [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($item.ShortPath)))',
    '      continue',
    '    }',
    '    $p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))',
    '    [Console]::WriteLine([int][IO.File]::GetAttributes($p))',
    '  } catch {',
    '    $ex = $_.Exception.GetBaseException()',
    '    if ($ex -is [IO.FileNotFoundException] -or $ex -is [IO.DirectoryNotFoundException]) { [Console]::WriteLine(-2) } else { [Console]::WriteLine(-1) }',
    '  }',
    '}',
  ].join('\n');
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const close = () => {
    signal?.removeEventListener('abort', close);
    child.stdin.end();
    child.kill();
  };
  // Spawn and broken-pipe errors close stdout. The pending reader then fails closed.
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.stdout.destroy());
  signal?.addEventListener('abort', close, { once: true });
  if (signal?.aborted) close();

  async function next() {
    const timer = setTimeout(close, 5000);
    try {
      const result = await lines.next();
      signal?.throwIfAborted();
      if (result.done) throw Error('无法读取本机文件属性');
      return result.value;
    } finally {
      clearTimeout(timer);
    }
  }
  async function nextNumber() {
    const value = await next();
    if (!/^-?\d+$/u.test(value)) throw Error('无法读取本机文件属性');
    return Number(value);
  }
  return {
    close,
    driveType: nextNumber,
    async attributes(filename: string) {
      signal?.throwIfAborted();
      child.stdin.write(Buffer.from(filename).toString('base64') + '\n');
      return nextNumber();
    },
    async shortPath(canonical: string) {
      signal?.throwIfAborted();
      child.stdin.write('short ' + Buffer.from(canonical).toString('base64') + '\n');
      const value = await next();
      if (!value || value === '-1') throw Error('无法读取本机短路径');
      return Buffer.from(value, 'base64').toString('utf8');
    },
  };
}
