import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AccountId } from '../shared/accounts';
import {
  articleMetadata, libraryCategory, libraryCommands, libraryRights, normalizeFeishuUrl,
  type LibraryCategory, type LibraryDetail, type LibraryItem, type LibraryList,
  type LibraryPreviewRow, type LibraryRights,
} from '../shared/library';
import { decodeDocument } from './library-decoder';
import type { DirectoryGrant, ScannedFile, ScanResult } from './library-scan';
import { decodeBody } from './library-markdown';
import type { StorageDomainHandle, StorageDomainService } from './platform';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().min(1).max(32767);
const n = z.number().int().nonnegative();
const timestamp = z.iso.datetime();
const source = z.strictObject({ key: digest, name: path, path, version: n });
const asset = z.strictObject({ relativePath: path, hash: digest, mime: z.string().max(100) });
const versionRecord = z.strictObject({
  metadata: articleMetadata.optional(), version: n.positive(), createdAt: timestamp, sourceName: path, relativePath: path,
  hash: digest, bodyHash: digest, assets: z.array(asset).max(256),
  warnings: z.array(z.string().max(200)).max(256),
});
const audit = z.strictObject({
  at: timestamp, version: n, reason: z.enum(['manual', 'version', 'source']), before: libraryRights, after: libraryRights,
});
const itemRecord = z.strictObject({
  id: z.uuid(), title: path, category: libraryCategory, kind: z.enum(['local', 'feishu']),
  revision: n.positive(), latestVersion: n, createdAt: timestamp, updatedAt: timestamp,
  sources: z.array(source).min(1), rights: libraryRights, audit: z.array(audit), versions: z.array(versionRecord),
});
const directoryGrant = z.strictObject({
  directory: path, device: z.string(), inode: z.string(), lastScannedAt: timestamp, sourceKeys: z.array(digest).max(2048).optional(),
});
const indexRecord = z.strictObject({
  v: z.literal(1), account_id: AccountId, revision: n, watchDir: directoryGrant.optional(), items: z.array(itemRecord),
});
type Index = z.infer<typeof indexRecord>;
type Item = z.infer<typeof itemRecord>;
const mib = 1024 * 1024;
const imageRecord = z.strictObject({
  v: z.literal(1), account_id: AccountId, hash: digest,
  base64: z.string().max(4 * Math.ceil(8 * mib / 3)),
});
const bodyRecord = imageRecord.extend({
  base64: z.string().max(4 * Math.ceil(2 * mib / 3)), text: z.string().max(2 * mib).optional(),
});
export const librarySpec = {
  name: 'dsh_studio_library', version: 1,
  tables: {
    indexes: { valueSchema: indexRecord },
    bodies: { valueSchema: bodyRecord },
    images: { valueSchema: imageRecord },
  },
} as const;

function initialRights(local: boolean): LibraryRights {
  return { local, deepseek: false, openai: false, quote: false, visual: false };
}

function sha256(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

function publicItem(item: Item): LibraryItem {
  const { id, title, category, kind, revision, latestVersion, createdAt, updatedAt, rights } = item;
  return { id, title, category, kind, revision, latestVersion, createdAt, updatedAt, rights,
    metadata: item.versions.at(-1)?.metadata,
    latestImageCount: item.versions.at(-1)?.assets.length ?? 0,
    sources: item.sources.map(({ name, path, version }) => ({ name, path, version })),
  };
}

function listing(index: Index): LibraryList {
  const keys = new Set(index.watchDir?.sourceKeys);
  const watchItemIds = index.watchDir ? index.items.filter(item => item.sources.some(source => keys.has(source.key))).map(item => item.id) : undefined;
  return { revision: index.revision, watchItemIds, items: index.items.map(publicItem)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title)) };
}

function clearExternalRights(item: Item, now: string, reason: 'version' | 'source') {
  const { local, deepseek, openai, quote, visual } = item.rights;
  if (deepseek || openai || quote || visual) {
    const after = initialRights(local);
    item.audit.push({ at: now, version: item.latestVersion, reason, before: item.rights, after });
    item.rights = after;
  }
}

function appendVersion(item: Item, file: ScannedFile, sourceName: string, now: string) {
  item.latestVersion++;
  item.versions.push({
    metadata: file.metadata, version: item.latestVersion, createdAt: now, sourceName, relativePath: file.relativePath,
    hash: file.hash, bodyHash: file.bodyHash, warnings: file.warnings,
    assets: file.assets.map(({ relativePath, hash, mime }) => ({ relativePath, hash, mime })),
  });
  item.title = file.title;
  clearExternalRights(item, now, 'version');
}

function newItem(kind: Item['kind'], title: string, category: LibraryCategory, now: string): Item {
  return {
    id: randomUUID(), title, category, kind, revision: 1, latestVersion: 0,
    createdAt: now, updatedAt: now, sources: [], rights: initialRights(kind === 'local'), versions: [], audit: [],
  };
}

/** Project the entire batch onto a private parsed index. Processing known sources together
 * keeps synchronized aliases together and preserves independent lineages when only one changes. */
function project(index: Index, scan: ScanResult, category: LibraryCategory, now: string) {
  const files = new Map(scan.files.map(file => [file.sourceKey, file]));
  const status = new Map<string, LibraryPreviewRow['status']>();
  const staged: ScannedFile[] = [];
  let changed = false;
  for (const original of [...index.items]) {
    if (original.kind !== 'local') continue;
    const previousHash = original.versions.at(-1)!.hash;
    const groups = new Map<string, Item['sources']>();
    for (const origin of original.sources) {
      const file = files.get(origin.key);
      const nextHash = file?.hash ?? previousHash;
      if (file) status.set(origin.key, nextHash === previousHash ? 'duplicate' : 'updated');
      const members = groups.get(nextHash) ?? [];
      members.push(origin);
      groups.set(nextHash, members);
    }
    if (groups.size === 1 && groups.has(previousHash)) {
      // Backfill pre-V3.4 snapshots from the same, byte-identical source when it is rescanned.
      const current = original.versions.at(-1)!;
      const scanned = original.sources.map(s => files.get(s.key)).find(f => f?.metadata);
      if (!current.metadata && scanned?.metadata) {
        current.metadata = scanned.metadata;
        original.title = scanned.title;
        original.revision++;
        changed = true;
      }
      continue;
    }
    const prior = structuredClone(original);
    let primary = true;
    for (const [nextHash, members] of groups) {
      const item = primary ? original : structuredClone(prior);
      if (!primary) {
        item.id = randomUUID();
        item.createdAt = now;
        index.items.push(item);
      }
      primary = false;
      item.sources = members;
      if (nextHash !== previousHash) {
        const file = files.get(members[0].key)!;
        appendVersion(item, file, scan.sourceName, now);
        staged.push(file);
        for (const origin of members) {
          const imported = files.get(origin.key)!;
          origin.name = scan.sourceName;
          origin.path = imported.relativePath;
          origin.version = item.latestVersion;
        }
      }
      item.revision++;
      item.updatedAt = now;
    }
    changed = true;
  }
  const byHash = new Map<string, Item>();
  for (const item of index.items) {
    if (item.kind === 'local') byHash.set(item.versions.at(-1)!.hash, item);
  }
  for (const file of scan.files) {
    if (status.has(file.sourceKey)) continue;
    let item = byHash.get(file.hash);
    if (item) {
      status.set(file.sourceKey, 'duplicate');
      clearExternalRights(item, now, 'source');
      item.updatedAt = now;
      item.revision++;
    } else {
      item = newItem('local', file.title, category, now);
      appendVersion(item, file, scan.sourceName, now);
      index.items.push(item);
      byHash.set(file.hash, item);
      staged.push(file);
      status.set(file.sourceKey, 'new');
    }
    item.sources.push({ key: file.sourceKey, name: scan.sourceName, path: file.relativePath, version: item.latestVersion });
    changed = true;
  }
  const rows: LibraryPreviewRow[] = [
    ...scan.files.map(file => ({
      relativePath: file.relativePath, title: file.title, status: status.get(file.sourceKey)!,
      warnings: file.warnings, assetCount: file.assets.length,
    })),
    ...scan.issues.map(issue => ({
      relativePath: issue.relativePath, title: issue.relativePath, status: issue.status, warnings: [issue.message],
    })),
  ];
  return { changed, rows, staged };
}

function getItem(index: Index, id: string) {
  const item = index.items.find(item => item.id === id);
  if (!item) throw Error('当前账号中没有此资料');
  return item;
}

/** The account controller serializes mutations with selection and archive. The index
 * is the only publication point; documents and images are immutable, account-scoped blobs. */
export class LibraryStore {
  private handle?: Promise<StorageDomainHandle>;
  constructor(private readonly domains: StorageDomainService) {}

  private domain() {
    if (!this.handle) {
      this.handle = this.domains.open(librarySpec);
      void this.handle.catch(() => { this.handle = undefined; });
    }
    return this.handle;
  }

  private async load(account: string): Promise<Index> {
    AccountId.parse(account);
    const record = (await this.domain()).table('indexes').get(account);
    if (record === undefined) return { v: 1, account_id: account, revision: 0, items: [] };
    const index = indexRecord.parse(record);
    if (index.account_id !== account) throw Error('资料库归属校验失败');
    return index;
  }

  private async publish(index: Index) {
    index.revision++;
    if (Buffer.byteLength(JSON.stringify(index)) > 8 * mib) throw Error('账号资料索引已达 8 MiB 上限');
    await (await this.domain()).table('indexes').put(index.account_id, indexRecord.parse(index));
  }

  async list(account: string) { return listing(await this.load(account)); }

  async item(account: string, id: string): Promise<LibraryItem> {
    return publicItem(getItem(await this.load(account), id));
  }

  async read(account: string, id: string, version?: number): Promise<LibraryDetail> {
    libraryCommands['library/read'].parse({ account_id: account, id, version });
    const item = getItem(await this.load(account), id);
    const selected = version ?? item.latestVersion;
    const snapshot = item.versions.find(row => row.version === selected);
    if (!snapshot && !(item.kind === 'feishu' && selected === 0)) throw Error('此资料没有指定的版本');
    let text = '';
    if (snapshot && item.rights.local) {
      const key = account + '.' + snapshot.bodyHash;
      const body = bodyRecord.parse((await this.domain()).table('bodies').get(key));
      const bytes = Buffer.from(body.base64, 'base64');
      if (body.account_id !== account || body.hash !== snapshot.bodyHash || sha256(bytes) !== body.hash)
        throw Error('正文快照校验失败');
      text = decodeBody(bytes);
    }
    return {
      ...publicItem(item), title: snapshot?.metadata?.originalTitle ?? item.title, metadata: snapshot?.metadata, version: selected, text, warnings: snapshot?.warnings ?? [],
      assets: item.rights.local ? snapshot?.assets ?? [] : [],
      versions: item.versions.map(({ version, createdAt, sourceName, relativePath }) =>
        ({ version, createdAt, sourceName, relativePath })), audit: item.audit,
    };
  }

  /** Future local consumers can resolve only images actually attached to this account/item/version. */
  async readAsset(account: string, id: string, version: number, hash: string) {
    const detail = await this.read(account, id, version);
    if (!detail.rights.local) throw Error('此资料未授权本机使用');
    if (!detail.assets.some(asset => asset.hash === hash)) throw Error('此资料版本没有指定的图片');
    return this.checkedImage(account, hash);
  }

  /** Resolve once from the already-authorized version, then verify each referenced blob. */
  async snapshotRenderer(account: string, id: string, version: number) {
    const detail = await this.read(account, id, version);
    if (!detail.rights.local) throw Error('此资料未授权本机使用');
    return {detail, image: (hash: string) => {
      if (!detail.assets.some(asset => asset.hash === hash)) throw Error('图片不属于所选版本');
      return this.checkedImage(account, hash);
    }};
  }

  private async checkedImage(account: string, hash: string) {
    const image = imageRecord.parse((await this.domain()).table('images').get(account + '.' + hash));
    if (image.account_id !== account || image.hash !== hash || sha256(Buffer.from(image.base64, 'base64')) !== hash)
      throw Error('图片快照校验失败');
    return image.base64;
  }

  async assetData(account: string, id: string, version: number, hash: string, signal: AbortSignal, thumbnail = false) {
    const item = getItem(await this.load(account), id);
    if (!item.rights.local) throw Error('此资料未授权本机使用');
    const asset = item.versions.find(v => v.version === version)?.assets.find(a => a.hash === hash);
    if (!asset) throw Error('此资料版本没有指定的图片');
    const encoded = await this.checkedImage(account, hash);
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.length > 8 * mib || bytes.toString('base64') !== encoded) throw Error('图片大小或编码无效');
    const { mime, width, height, thumbnail: preview } = await decodeDocument(thumbnail ? 'thumbnail' : 'raster', bytes, signal);
    if (mime !== asset.mime) throw Error('图片格式与附件记录不一致');
    return { mime, width, height, size: bytes.length, dataUrl: preview ? 'data:image/png;base64,' + preview : 'data:' + mime + ';base64,' + encoded };
  }

  async watchDirectory(account: string) {
    return (await this.load(account)).watchDir;
  }

  async saveWatchDirectory(account: string, grant: DirectoryGrant, scan: ScanResult) {
    const index = await this.load(account);
    const sourceKeys = scan.files.filter(f => /\.(?:md|markdown|html?|txt)$/iu.test(f.relativePath)).map(f => f.sourceKey);
    index.watchDir = { ...grant, sourceKeys, lastScannedAt: new Date().toISOString() };
    // This preference does not invalidate an import plan for the unchanged library.
    await (await this.domain()).table('indexes').put(account, indexRecord.parse(index));
    return { directory: grant.directory, lastScannedAt: index.watchDir.lastScannedAt };
  }

  async plan(account: string, scan: ScanResult) {
    const index = await this.load(account);
    const { rows } = project(index, scan, 'own', new Date().toISOString());
    return { revision: index.revision, rows };
  }

  /** An interruption before publication can leave unreachable blobs. Sweep this account's
   * keys under the controller write lock on the next import; historical versions are roots. */
  private async sweep(domain: StorageDomainHandle, index: Index) {
    const prefix = index.account_id + '.';
    const bodies = new Set<string>(), images = new Set<string>();
    for (const item of index.items) {
      for (const version of item.versions) {
        bodies.add(prefix + version.bodyHash);
        for (const asset of version.assets) images.add(prefix + asset.hash);
      }
    }
    for (const [name, keep] of [['bodies', bodies], ['images', images]] as const) {
      const table = domain.table(name);
      for (const key of table.keys()) {
        if (key.startsWith(prefix) && !keep.has(key)) await table.delete(key);
      }
    }
  }

  private async stage(domain: StorageDomainHandle, account: string, files: ScannedFile[]) {
    const bodies = domain.table('bodies'), images = domain.table('images');
    for (const file of files) {
      const key = account + '.' + file.bodyHash;
      if (bodies.get(key) === undefined) {
        if (sha256(Buffer.from(file.bodyBase64, 'base64')) !== file.bodyHash) throw Error('导入正文校验失败');
        await bodies.put(key, bodyRecord.parse({
          v: 1, account_id: account, hash: file.bodyHash, base64: file.bodyBase64,
        }));
      }
      for (const asset of file.assets) {
        const assetKey = account + '.' + asset.hash;
        if (images.get(assetKey) !== undefined) continue;
        if (sha256(Buffer.from(asset.base64, 'base64')) !== asset.hash) throw Error('导入图片校验失败');
        await images.put(assetKey, imageRecord.parse({
          v: 1, account_id: account, hash: asset.hash, base64: asset.base64,
        }));
      }
    }
  }

  async commit(account: string, scan: ScanResult, category: LibraryCategory, expectedRevision: number) {
    const index = await this.load(account);
    if (index.revision !== expectedRevision) throw Error('资料库已更新，请重新预检');
    const domain = await this.domain();
    await this.sweep(domain, index);
    const { changed, staged } = project(index, scan, libraryCategory.parse(category), new Date().toISOString());
    if (changed) {
      await this.stage(domain, account, staged);
      await this.publish(index);
    }
    return listing(index);
  }

  async rights(account: string, id: string, revision: number, rights: LibraryRights) {
    const input = libraryCommands['library/rights'].parse({ account_id: account, id, revision, rights });
    const index = await this.load(account);
    const item = getItem(index, id);
    if (item.revision !== revision) throw Error('资料已更新，请刷新后重新核对授权');
    if (!item.latestVersion) throw Error('飞书链接待读取，读取资料后才能登记授权');
    if (Object.entries(input.rights).some(([key, allowed]) => item.rights[key as keyof LibraryRights] !== allowed)) {
      const now = new Date().toISOString();
      item.audit.push({ at: now, version: item.latestVersion, reason: 'manual', before: item.rights, after: input.rights });
      item.rights = input.rights;
      item.revision++;
      item.updatedAt = now;
      await this.publish(index);
    }
    return this.read(account, id);
  }

  async search(account: string, query: string, signal: AbortSignal) {
    const term = query.trim().toLocaleLowerCase();
    const { items } = await this.list(account);
    const ids: string[] = [];
    const bodies = (await this.domain()).table('bodies');
    const index = await this.load(account);
    const records = new Map(index.items.map(item => [item.id, item]));
    for (const item of items) {
      signal.throwIfAborted();
      if ([item.title, ...item.sources.flatMap(s => [s.name,s.path])].some(value => value.toLocaleLowerCase().includes(term))) {
        ids.push(item.id); continue;
      }
      if (!item.rights.local || !item.latestVersion) continue;
      const version = records.get(item.id)?.versions.at(-1);
      if (!version) continue;
      const blob = bodyRecord.parse(bodies.get(account + '.' + version.bodyHash));
      if (blob.account_id !== account || blob.hash !== version.bodyHash) throw Error('正文归属校验失败');
      const bytes = Buffer.from(blob.base64, 'base64');
      if (sha256(bytes) !== version.bodyHash) throw Error('正文完整性校验失败');
      if (decodeBody(bytes).toLocaleLowerCase().includes(term)) ids.push(item.id);
    }
    return { ids };
  }

  async syncFeishu(account: string, id: string, revision: number, text: string, online: boolean) {
    const index = await this.load(account), item = getItem(index, id);
    if (item.kind !== 'feishu' || item.revision !== revision) throw Error('资料已更新，请刷新后再拉取');
    if (item.latestVersion && !item.rights.local) throw Error('本机使用权已撤回');
    const bytes = Buffer.from(text, 'utf8');
    if (!text.trim() || bytes.length > 2 * mib) throw Error('请选择 2 MiB 以内的非空正文');
    const hash = sha256(bytes);
    if (item.versions.at(-1)?.bodyHash === hash) return this.read(account, id);
    const origin = item.sources[0], now = new Date().toISOString();
    const file: ScannedFile = { sourceKey: origin.key, relativePath: origin.path, title: item.title, text,
      bodyHash: hash, hash, bodyBase64: bytes.toString('base64'), assets: [],
      warnings: [online ? '通过本机个人飞书只读身份拉取正文。' : '本版本由编辑从飞书导出后导入。'] };
    await this.stage(await this.domain(), account, [file]);
    if (!item.latestVersion) item.rights = initialRights(true);
    appendVersion(item, file, origin.name, now);
    origin.version = item.latestVersion;
    item.updatedAt = now; item.revision++;
    await this.publish(index);
    return this.read(account, id);
  }

  async feishu(account: string, name: string, url: string, category: LibraryCategory) {
    const input = libraryCommands['library/feishu'].parse({ account_id: account, name, url, category });
    const path = normalizeFeishuUrl(input.url);
    const index = await this.load(account);
    const prior = index.items.find(item => item.kind === 'feishu' && item.sources[0].path === path);
    if (prior) return this.read(account, prior.id);
    const item = newItem('feishu', input.name, input.category, new Date().toISOString());
    item.sources.push({ key: sha256(path), path, version: 0, name: input.name });
    index.items.push(item);
    await this.publish(index);
    return this.read(account, item.id);
  }

  async close() {
    if (this.handle) await (await this.handle).close();
  }
}
