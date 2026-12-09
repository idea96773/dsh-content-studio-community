import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { scanLibraryDirectory } from '../../src/host/library-scan';

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const webp = Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=', 'base64');
const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
let temp: string;
let root: string;

beforeEach(async () => {
  temp = await mkdtemp(path.join(await realpath(tmpdir()), 'studio-library-scan-'));
  root = path.join(temp, '资料包');
  await mkdir(root);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(temp, { recursive: true, force: true });
});

describe('library directory preflight', () => {
  it('keeps explicit publication and download dates separate and reads the original HTML link',async()=>{
    await writeFile(path.join(root,'a.md'),'---\ntitle: 原始标题\npublisher: 合成公众号\npublished_at: 2026-11-01\ndownloaded_at: 2026-12-07\n---\n正文');
    await writeFile(path.join(root,'b.html'),'<meta property="og:title" content="原始网页"><meta property="og:url" content="https://example.org/article"><p>正文</p>');
    await writeFile(path.join(root,'c.md'),'# 无字段\n\n发布时间：2026-02-31');
    const scan=await scanLibraryDirectory(root);
    expect(scan.files[0]).toMatchObject({title:'原始标题',metadata:{publisher:'合成公众号',publishedAt:'2026-11-01',downloadedAt:'2026-12-07'}});
    expect(scan.files[1]).toMatchObject({title:'原始网页',metadata:{originalUrl:'https://example.org/article'}});
    expect(scan.files[2].metadata).toEqual({originalTitle:'无字段'});
    expect(scan.grant?.directory).toBe(root);
    const file=await scanLibraryDirectory(path.join(root,'a.md'));
    expect(file.grant).toBeUndefined();
    await expect(scanLibraryDirectory(root,undefined,false,{...scan.grant!,inode:'unrelated'})).rejects.toThrow('重新选择');
  });

  it.runIf(process.platform === 'win32')('imports the same material through Windows long, mixed and short paths', async () => {
    const folder = path.join(root, 'Study Material Collection');
    const filename = path.join(folder, 'Library Article Draft.markdown');
    await mkdir(folder);
    await writeFile(filename, '# 短路径素材');
    await writeFile(path.join(folder, 'second.txt'), '另一篇素材');
    // Ask Windows for the aliases assigned to the fixture on this volume.
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
      '$fso = New-Object -ComObject Scripting.FileSystemObject',
      '$file = $fso.GetFile($env:STUDIO_TEST_ARTICLE)',
      '[Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($file.ParentFolder.ShortPath)))',
      '[Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($file.ShortName)))',
    ].join('\n')], { windowsHide: true, env: { ...process.env, STUDIO_TEST_ARTICLE: filename } });
    const [shortFolder, shortName] = stdout.split(/\r?\n/u).map(line => Buffer.from(line, 'base64').toString());
    expect(path.basename(shortFolder), 'The temporary volume must assign a short directory name').toMatch(/^[^ .]{1,8}$/u);
    expect(shortName, 'The temporary volume must assign a short file name').toMatch(/^[^ .]{1,8}\.[^ .]{1,3}$/u);
    const canonical = await scanLibraryDirectory(folder);
    expect(canonical.issues).toEqual([]);
    expect(canonical.files.map(file => [file.relativePath, file.text])).toEqual([
      [path.basename(filename), '# 短路径素材'], ['second.txt', '另一篇素材'],
    ]);
    expect(await scanLibraryDirectory(shortFolder)).toEqual(canonical);
    const selected = await scanLibraryDirectory(filename);
    expect(selected.files).toEqual([canonical.files[0]]);
    for (const selection of [path.join(folder, shortName.toLowerCase()), path.join(shortFolder, shortName)]) {
      expect(await scanLibraryDirectory(selection)).toEqual(selected);
    }
  });

  it('captures article and two local images, ignores code and remote links, reports missing and unsupported entries', async () => {
    const network = vi.fn(() => { throw Error('network must be unused'); });
    vi.stubGlobal('fetch', network);
    const article = path.join(root, '文章');
    await mkdir(path.join(article, '图片'), { recursive: true });
    await writeFile(path.join(article, '图片', '图 一.png'), pixel);
    await writeFile(path.join(article, '图片', '图二.png'), pixel);
    const body = [
      '# 同行文章', '![第一张][首图]', '[首图]: <图片/图%20一.png>',
      '<img alt="图例" src="图片/图二.png">', '![失效](图片/缺图.png)',
      '![网络](https://example.invalid/secret.png?credential=privatedata)',
      '`![仅作示例](demo.png)`', '```md', '![代码](code.png)', '```',
    ].join('\n\n');
    await writeFile(path.join(article, 'index.md'), body);
    await writeFile(path.join(root, '编辑笔记.TXT'), Buffer.from('d6d0cec4', 'hex')); // GB18030
    await writeFile(path.join(root, '附件.pdf'), 'unsupported');
    await writeFile(path.join(root, '损坏.txt'), Buffer.from([0, 1, 2, 3]));
    const result = await scanLibraryDirectory(root);
    expect(result.sourceName).toBe('资料包');
    expect(result.files).toHaveLength(2);
    const entry = result.files.find(file => file.title === '同行文章')!;
    expect(entry.text).toBe(body);
    expect(entry.bodyBase64).toBe(Buffer.from(body).toString('base64'));
    expect(entry.assets.map(a => a.relativePath)).toEqual(['文章/图片/图 一.png', '文章/图片/图二.png']);
    expect(entry.assets[0].base64).toBe(pixel.toString('base64'));
    expect(entry.warnings).toHaveLength(2);
    expect(entry.warnings.join('')).toContain('缺图.png');
    expect(entry.warnings.join('')).not.toContain('privatedata');
    expect(result.files.find(f => f.title === '编辑笔记')?.text).toBe('中文');
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ relativePath: '附件.pdf', status: 'unreadable' }),
      expect.objectContaining({ relativePath: '损坏.txt', status: 'unreadable' }),
    ]));
    expect(result.issues).toHaveLength(2);
    expect(network).not.toHaveBeenCalled();
  });

  it('preserves source bytes and changes the fingerprint for image-only revisions; copied bundles deduplicate', async () => {
    const file = path.join(root, '原文.md');
    await writeFile(file, Buffer.from('\ufeff# 笔记\n![图](figure.png)', 'utf16le'));
    const original = await readFile(file);
    await writeFile(path.join(root, 'figure.png'), pixel);
    const copy = path.join(temp, '另一个目录', '资料包');
    await cp(root, copy, { recursive: true });
    const [first, duplicate] = await Promise.all([scanLibraryDirectory(root), scanLibraryDirectory(copy)]);
    expect(first.files[0].sourceKey).not.toBe(duplicate.files[0].sourceKey);
    expect(first.files[0].hash).toBe(duplicate.files[0].hash);
    expect(first.files[0].title).toBe('笔记');
    await writeFile(path.join(root, 'figure.png'), webp);
    const next = (await scanLibraryDirectory(root)).files[0];
    expect(next.sourceKey).toBe(first.files[0].sourceKey);
    expect(next.bodyHash).toBe(first.files[0].bodyHash);
    expect(next.hash).not.toBe(first.files[0].hash);
    expect(next.assets[0]).toMatchObject({ mime: 'image/webp', relativePath: 'figure.png', base64: webp.toString('base64') });
    expect(first.files[0].assets[0].base64).toBe(pixel.toString('base64'));
    expect(first.files[0].bodyBase64).toBe(original.toString('base64'));
    expect(await readFile(file)).toEqual(original);
  });

  it('decodes passive rasters by content and rejects disguised markup and broken raster data', async () => {
    const inputs: Record<string, Buffer> = {
      'png.jpg': pixel, 'webp.jpeg': webp, 'markup.png': Buffer.from('<svg><text>example</text></svg>'),
      'broken.gif': Buffer.from('GIF89a'), 'truncated.webp': webp.subarray(0, -8),
      'bad-crc.png': Buffer.from(pixel), 'trailing.png': Buffer.concat([pixel, Buffer.from('trailing')]),
    };
    inputs['bad-crc.png'][45] ^= 1;
    for (const [name, data] of Object.entries(inputs)) await writeFile(path.join(root, name), data);
    const result = await scanLibraryDirectory(root);
    expect(result.files.map(f => [f.relativePath, f.assets[0].mime])).toEqual([['png.jpg','image/png'], ['webp.jpeg','image/webp']]);
    for (const file of result.files) expect(Buffer.from(file.assets[0].base64,'base64')).toEqual(inputs[file.relativePath]);
    expect(result.issues.map(i => i.relativePath).sort()).toEqual(['bad-crc.png','broken.gif','markup.png','trailing.png','truncated.webp']);
  });

  it('refuses root ancestors, nested junctions, file URLs, escaped paths and UNC image references', async () => {
    const external = path.join(temp, 'external');
    await mkdir(path.join(external, 'nested'), { recursive: true });
    await writeFile(path.join(external, 'outside.png'), pixel);
    await writeFile(path.join(external, 'nested', 'private.txt'), 'unrelated');
    const link = path.join(root, 'via');
    await symlink(external, link, dirLink);
    const article = [
      '![junction](via/outside.png)', '![escape](%2e%2e/external/outside.png)',
      '![file](file:///share/outside.png)', '![UNC](//server/share/photo.png)',
    ].join('\n');
    await writeFile(path.join(root, 'note.md'), article);
    const result = await scanLibraryDirectory(root);
    expect(result.files.map(f => f.relativePath)).toEqual(['note.md']);
    expect(result.files[0].warnings).toHaveLength(4);
    expect(result.files[0].assets).toEqual([]);
    expect(result.issues.find(i => i.relativePath === 'via')?.status).toBe('unreadable');
    await expect(scanLibraryDirectory(path.join(link, 'nested'))).rejects.toThrow('目录无法读取');
    for (const input of ['relative', '//server/share', 'https://example.invalid/x', '\\\\server\\share']) {
      await expect(scanLibraryDirectory(input)).rejects.toThrow('绝对路径');
    }
  });

  it('rejects oversized article snapshots and caps total bytes, including an image shared by many articles', async () => {
    const oversize = path.join(root, 'too-big.txt');
    await writeFile(oversize, '');
    await truncate(oversize, 2 * 1024 * 1024 + 1);
    expect((await scanLibraryDirectory(root)).issues[0].message).toContain('2 MiB');
    const image = path.join(root, 'large.png');
    await writeFile(image, pixel);
    await truncate(image, 8 * 1024 * 1024);
    for (let i = 0; i < 4; i++) await writeFile(path.join(root, i + '.md'), '# 资料\n![图](large.png)');
    await expect(scanLibraryDirectory(root)).rejects.toThrow('32 MiB');
  });

  it('lets an interrupted scan abort, and a later scan retry with original bytes', async () => {
    await writeFile(path.join(root, '原件.txt'), '原始资料');
    const controller = new AbortController();
    const scanning = scanLibraryDirectory(root, controller.signal);
    controller.abort();
    await expect(scanning).rejects.toThrow();
    expect((await scanLibraryDirectory(root)).files[0].text).toBe('原始资料');
  });

  it.runIf(process.platform === 'win32')('leaves Windows offline files for the user to download', async () => {
    const filename = path.join(root, '未下载.txt');
    await writeFile(filename, '用合成文件检查离线标记');
    const run = promisify(execFile);
    await run('attrib.exe', ['+O', filename], { windowsHide: true });
    try {
      const scan = await scanLibraryDirectory(root);
      expect(scan.files).toEqual([]);
      expect(scan.issues).toEqual([{
        relativePath: '未下载.txt', status: 'unreadable', message: '文件尚未下载到本机',
      }]);
    } finally {
      await run('attrib.exe', ['-O', filename], { windowsHide: true });
    }
  });

  it('handles a batch of 60 article packages with stable order, shared images and distinct sources', async () => {
    await writeFile(path.join(root, 'figure.png'), pixel);
    await Promise.all(Array.from({ length: 60 }, async (_, index) => {
      const dir = path.join(root, String(index).padStart(2, '0'));
      await mkdir(dir);
      await writeFile(path.join(dir, 'index.md'), '# 资料\n![图](../figure.png)\n');
    }));
    const scan = await scanLibraryDirectory(root);
    expect(scan.issues).toEqual([]);
    expect(scan.files).toHaveLength(60);
    expect(scan.files[0].relativePath).toBe('00/index.md');
    expect(scan.files[59].relativePath).toBe('59/index.md');
    expect(new Set(scan.files.map(f => f.hash)).size).toBe(1);
    expect(new Set(scan.files.map(f => f.sourceKey)).size).toBe(60);
    expect(scan.files.every(f => f.warnings.length === 0 && f.assets.length === 1)).toBe(true);
  });
});
