import { execFile } from 'node:child_process';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { WewriteServiceError } from './service-errors';
import { windowsFileAttributes } from './library-windows-files';

const run = promisify(execFile);
const windows = process.platform === 'win32';

export class FileProblem extends Error {}

export function scanError(message: string) {
  return new WewriteServiceError('library-scan', message);
}

export function isInside(root: string, filename: string): boolean {
  const fromRoot = path.relative(root, filename);
  return fromRoot !== '..' && !fromRoot.startsWith('..' + path.sep) && !path.isAbsolute(fromRoot);
}

export function isLocalAbsolute(input: string) {
  if (/[\u0000-\u001f]/u.test(input) || /^[/\\]{2}/u.test(input)) return false;
  if (!windows) return path.isAbsolute(input);
  // Excludes drive-relative paths, device namespaces, alternate data streams and Win32 aliases.
  return /^[a-z]:[/\\]/iu.test(input) && input.slice(3).split(/[/\\]/u).every(validWindowsPart);
}

export function validWindowsPart(part: string) {
  return !/[:"<>|?*]/u.test(part) && !/[. ]$/u.test(part) &&
    !/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part);
}

// Look up mounts without probing a remote filesystem. On Windows only the drive
// letter goes to PowerShell. The source path never enters the command string.
async function mountGuard(root: string, signal?: AbortSignal) {
  let remotePaths: string[] = [];
  if (windows) {
    const helper = windowsFileAttributes(root[0].toUpperCase(), signal);
    try {
      if (![2, 3, 5, 6].includes(await helper.driveType())) throw scanError('请选择本机磁盘中的目录。');
    } catch (error) {
      helper.close();
      throw error;
    }
    return {
      close: helper.close,
      shortPath: helper.shortPath,
      async check(filename: string) {
        const flags = await helper.attributes(filename);
        if (flags === -2) throw Object.assign(new FileProblem('文件缺失'), { code: 'ENOENT' });
        if (flags < 0) throw new FileProblem('文件缺失或无法读取');
        // FILE_ATTRIBUTE_OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS.
        if (flags & (0x1000 | 0x40000 | 0x400000)) throw new FileProblem('文件尚未下载到本机');
      },
    };
  } else if (process.platform === 'linux') {
    const mounts = await readFile('/proc/self/mountinfo', 'utf8');
    for (const line of mounts.split('\n')) {
      const [location, details] = line.split(' - ');
      if (/^(?:autofs|nfs\d*|cifs|smb\w*|ceph|9p|afs|davfs|fuse(?:\.\S+)?)(?: |$)/u.test(details ?? '')) {
        remotePaths.push(location.split(' ')[4].replace(/\\([0-7]{3})/gu, (_, oct: string) => String.fromCharCode(parseInt(oct, 8))));
      }
    }
  } else if (process.platform === 'darwin') {
    const { stdout } = await run('/sbin/mount', [], { signal });
    remotePaths = stdout.split('\n').flatMap(line => {
      const match = / on (.+) \(([^)]+)\)$/u.exec(line);
      return match && !match[2].split(', ').includes('local') ? [match[1]] : [];
    });
  }
  return {
    close: () => {},
    check(filename: string) {
      if (remotePaths.some(mount => isInside(mount, filename))) throw new FileProblem('已跳过网络挂载目录');
    },
  };
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}

function matchesWindowsAlias(filename: string, canonical: string, shortPath: string) {
  // A caller can spell each component independently using either of its two
  // Windows names. Compare all components, including the drive and ancestors.
  const input = filename.toLowerCase().split(path.sep);
  const long = canonical.toLowerCase().split(path.sep);
  const short = shortPath.toLowerCase().split(path.sep);
  return input.length === long.length && input.length === short.length &&
    input.every((part, i) => part === long[i] || part === short[i]);
}

export async function localFilesystem(directory: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const input = directory.trim();
  if (!isLocalAbsolute(input) || input.split(/[/\\]/u).includes('..')) throw scanError('请输入本机目录的完整绝对路径。');
  let root = path.resolve(input);
  let selectedFile: string | undefined;
  let guard!: Awaited<ReturnType<typeof mountGuard>>;
  const checkedAncestors = new Set<string>();
  async function checkMount(filename: string, isAncestor: boolean) {
    if (isAncestor && checkedAncestors.has(filename)) return;
    await guard.check(filename);
    if (isAncestor) checkedAncestors.add(filename);
  }
  // Check every component, including ancestors of the selected root. realpath
  // equality alone would silently normalize links pointing back into the tree.
  async function inspectPath(filename: string) {
    if (!isInside(root, filename)) throw new FileProblem('已阻止目录外路径');
    let cursor = path.parse(filename).root;
    await checkMount(cursor, cursor !== filename);
    let entry = await lstat(cursor, { bigint: true });
    for (const part of filename.slice(cursor.length).split(path.sep).filter(Boolean)) {
      signal?.throwIfAborted();
      cursor = path.join(cursor, part);
      await checkMount(cursor, cursor !== filename);
      entry = await lstat(cursor, { bigint: true });
      if (entry.isSymbolicLink()) throw new FileProblem('已跳过符号链接或目录联接');
    }
    const canonical = await realpath(filename);
    if (path.relative(filename, canonical) !== '') {
      if (!guard.shortPath || path.parse(canonical).root.toLowerCase() !== path.parse(filename).root.toLowerCase() ||
          !matchesWindowsAlias(filename, canonical, await guard.shortPath(canonical))) {
        throw new FileProblem('已跳过重定向路径');
      }
    }
    return { entry, canonical };
  }
  async function inspect(filename: string) {
    const { entry, canonical } = await inspectPath(filename);
    if (!isInside(root, canonical)) throw new FileProblem('已阻止目录外路径');
    return entry;
  }
  try {
    guard = await mountGuard(root, signal);
    const { entry: selected, canonical } = await inspectPath(root);
    if (!selected.isDirectory() && !selected.isFile()) throw new Error();
    root = canonical;
    if (selected.isFile()) { selectedFile = canonical; root = path.dirname(canonical); }
  } catch (error) {
    guard?.close();
    signal?.throwIfAborted();
    if (error instanceof WewriteServiceError) throw error;
    throw Object.assign(scanError('目录无法读取，请检查目录存在、可读，且路径不经过链接或网络挂载。'), { cause: error });
  }

  async function readSnapshot(filename: string, limit: number, chargeBytes: (n: number) => void) {
    const before = await inspect(filename);
    if (!before.isFile()) throw new FileProblem('仅支持普通文件');
    if (before.size > BigInt(limit)) throw new FileProblem(`超过单个文件 ${limit / 1048576} MiB 上限`);
    const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || !sameFile(before, opened) || !sameFile(await inspect(filename), opened)) {
        throw new FileProblem('扫描时文件路径已变更，请重试');
      }
      if (opened.size > BigInt(limit)) throw new FileProblem('文件过大');
      const size = Number(opened.size);
      chargeBytes(size);
      const bytes = Buffer.alloc(size);
      let position = 0;
      while (position < size) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(bytes, position, Math.min(65536, size - position), position);
        if (!bytesRead) throw new FileProblem('扫描时文件已变更，请重试');
        position += bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      if (after.size !== opened.size || after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs ||
          !sameFile(await inspect(filename), after)) throw new FileProblem('扫描时文件已变更，请重试');
      return bytes;
    } finally {
      await handle.close();
    }
  }
  return { root, selectedFile, inspect, readSnapshot, close: guard.close };
}
