import { marked } from 'marked';
import { z } from 'zod';
import { AccountId } from '../shared/accounts';
import type { LibraryDetail, LibraryItem } from '../shared/library';
import {
  peerCommands, peerNote, peerSource,
  type PeerDetail, type PeerList, type PeerRow, type PeerSnapshot, type PeerTopic,
} from '../shared/peer-research';
import type { LibraryStore } from './library-store';
import type { KvTable, StorageDomainHandle, StorageDomainService } from './platform';

const positive = z.number().int().positive();
const fileLocation = z.strictObject({
  version: positive, sourceName: z.string().min(1), relativePath: z.string().min(1),
});
const location = fileLocation.extend({ paragraph: positive });
const researchRecord = z.strictObject({
  v: z.literal(1), account_id: AccountId, library_id: z.uuid(), revision: positive,
  source: peerSource, sourceChecked: fileLocation.nullable().optional(),
  note: z.strictObject({ fields: peerNote, anchor: location }).nullable(),
  updatedAt: z.iso.datetime(),
});
type ResearchRecord = z.infer<typeof researchRecord>;
type ListInput = z.infer<(typeof peerCommands)['peer/list']>;
type SaveInput = z.infer<(typeof peerCommands)['peer/saveNote' | 'peer/saveSource']>;
export const peerResearchSpec = {
  name: 'dsh_studio_peer_research', version: 1, tables: { records: { valueSchema: researchRecord } },
} as const;
const blankSource = { publisher: '', date: '', url: '' };

function isSample(item: LibraryItem) {
  return item.latestVersion > 0 && item.category === 'peer';
}

function summarize(item: LibraryItem, record?: ResearchRecord): PeerRow {
  const note = record?.note;
  const status = !item.rights.local ? 'restricted' : !note ? 'pending'
    : note.anchor.version === item.latestVersion ? 'reviewed' : 'stale';
  return {
    id: item.id, title: item.title, version: item.latestVersion, status,
    publisher: record?.source.publisher ?? '', date: record?.source.date ?? '',
    question: note?.fields.question ?? '', tags: note?.fields.tags ?? [],
  };
}

function collectTopics(rows: PeerRow[]): PeerTopic[] {
  const groups = new Map<string, PeerTopic['articles']>();
  for (const { tags, id, title, publisher, question } of rows) {
    for (const tag of new Set(tags)) {
      const articles = groups.get(tag) ?? [];
      articles.push({ id, title, publisher, question });
      groups.set(tag, articles);
    }
  }
  return [...groups].map(([topic, articles]) => ({
    topic, articles, articleCount: articles.length,
    publisherCount: new Set(articles.map(a => a.publisher).filter(Boolean)).size,
  })).sort((a, b) => b.articleCount - a.articleCount || a.topic.localeCompare(b.topic, 'zh-CN'));
}

// Number nonempty Markdown blocks or plain-text paragraphs on the immutable version.
export function peerSnapshot(detail: LibraryDetail): PeerSnapshot {
  const version = detail.versions.find(s => s.version === detail.version);
  if (!version) throw Error('未找到已导入的正文版本');
  const blocks = /\.(?:md|markdown)$/iu.test(version.relativePath)
    ? marked.lexer(detail.text).map(token => token.raw)
    : detail.text.split(/\r\n|[\r\n]/u);
  return {
    version: version.version, sourceName: version.sourceName, relativePath: version.relativePath, imageCount: detail.assets.length,
    paragraphs: blocks.map(block => block.trim()).filter(Boolean).map((text, i) => ({ number: i + 1, text })),
  };
}

/** All operations run under the same account lock as imports, rights changes and archiving. */
export class PeerResearchStore {
  private handle?: Promise<StorageDomainHandle>;

  constructor(private readonly domains: StorageDomainService, private readonly library: LibraryStore) {}

  private async table() {
    if (!this.handle) {
      this.handle = this.domains.open(peerResearchSpec);
      void this.handle.catch(() => { this.handle = undefined; });
    }
    return (await this.handle).table('records');
  }

  private load(table: KvTable<unknown>, account: string, id: string) {
    const raw = table.get(account + '.' + id);
    if (raw === undefined) return undefined;
    const record = researchRecord.parse(raw);
    if (record.account_id !== account || record.library_id !== id) throw Error('研究记录归属校验失败');
    return record;
  }

  /** Return only current reviewed anchors and questions; browsing topics needs no document bytes. */
  async topicNotes(account: string, items: LibraryItem[]) {
    const table = await this.table();
    return new Map(items.filter(item => isSample(item) && item.rights.local).flatMap(item => {
      const record = this.load(table, account, item.id);
      const note = record?.note;
      return record && note?.anchor.version === item.latestVersion
        ? [[item.id, { revision: record.revision, question: note.fields.question, ...note.anchor }] as const]
        : [];
    }));
  }

  async list(input: ListInput): Promise<PeerList> {
    const account = input.account_id;
    const items = (await this.library.list(account)).items.filter(isSample);
    const table = await this.table();
    const rows = items.map(item => summarize(item, item.rights.local ? this.load(table, account, item.id) : undefined));
    const reviewed = rows.filter(row => row.status === 'reviewed');
    const query = input.query?.toLocaleLowerCase();
    return {
      total: rows.length, reviewed: reviewed.length, topics: collectTopics(reviewed),
      restrictedIds: rows.filter(row => row.status === 'restricted').map(row => row.id),
      publishers: [...new Set(rows.map(row => row.publisher).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
      items: rows.filter(row =>
        (!input.status || row.status === input.status) &&
        (input.publisher === undefined || (row.status !== 'restricted' && row.publisher === input.publisher)) &&
        (!input.topic || (row.status === 'reviewed' && row.tags.includes(input.topic))) &&
        (!query || row.title.toLocaleLowerCase().includes(query) || row.question.toLocaleLowerCase().includes(query))),
    };
  }

  private async item(account: string, id: string) {
    const item = await this.library.item(account, id);
    if (!isSample(item)) throw Error('当前账号中没有此同行资料');
    return item;
  }

  private async detail(account: string, item: LibraryItem, record?: ResearchRecord, current?: PeerSnapshot): Promise<PeerDetail> {
    const row = summarize(item, record);
    const base = {
      ...row, revision: record?.revision ?? 0, libraryRevision: item.revision, updatedAt: record?.updatedAt ?? null,
    };
    if (!item.rights.local) return { ...base, source: null, sourceChecked: null, note: null, current: null, anchor: null };
    const latest = current ?? peerSnapshot(await this.library.read(account, item.id));
    const stored = record?.note;
    let anchor: PeerDetail['anchor'] = null;
    if (stored) {
      const linked = stored.anchor.version === latest.version ? latest
        : peerSnapshot(await this.library.read(account, item.id, stored.anchor.version));
      const paragraph = linked.paragraphs[stored.anchor.paragraph - 1];
      if (!paragraph || stored.anchor.sourceName !== linked.sourceName || stored.anchor.relativePath !== linked.relativePath)
        throw Error('研究记录与原文段落不一致，请检查已导入版本');
      anchor = { ...stored.anchor, text: paragraph.text };
    }
    return {
      ...base, source: record?.source ?? blankSource, sourceChecked: record?.sourceChecked ?? null,
      note: stored?.fields ?? null, current: latest, anchor,
    };
  }

  async read(account: string, id: string) {
    const item = await this.item(account, id);
    const record = item.rights.local ? this.load(await this.table(), account, id) : undefined;
    return this.detail(account, item, record);
  }

  async save(input: SaveInput) {
    const { account_id: account, id } = input;
    const item = await this.item(account, id);
    if (!item.rights.local) throw Error('此资料未授权本机使用，无法保存研究记录');
    if (input.libraryRevision !== item.revision || input.version !== item.latestVersion)
      throw Error('资料版本或授权已变化，请重新核对原文后保存');
    const table = await this.table();
    const prior = this.load(table, account, id);
    if (input.revision !== (prior?.revision ?? 0)) throw Error('研究记录已被更新，请重新核对后保存');
    const current = peerSnapshot(await this.library.read(account, id));
    const { version, sourceName, relativePath } = current;
    let note = prior?.note ?? null;
    if ('note' in input) {
      if (!current.paragraphs[input.paragraph - 1]) throw Error('请选择当前版本中的原文段落');
      note = {
        fields: { ...input.note, tags: [...new Set(input.note.tags)] },
        anchor: { version, sourceName, relativePath, paragraph: input.paragraph },
      };
    }
    const next = researchRecord.parse({
      v: 1, account_id: account, library_id: id, revision: input.revision + 1, note,
      source: 'source' in input ? input.source : prior?.source ?? blankSource,
      sourceChecked: 'source' in input ? { version, sourceName, relativePath } : prior?.sourceChecked ?? null,
      updatedAt: new Date().toISOString(),
    });
    const result = await this.detail(account, item, next, current);
    await table.put(account + '.' + id, next);
    return result;
  }

  async close() {
    if (this.handle) await (await this.handle).close();
  }
}
