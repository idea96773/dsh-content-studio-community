import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AccountId } from '../shared/accounts';
import type { StoredStrategy } from '../shared/strategy';
import {
  topicCommands, topicFields, topicRef, type TopicCard, type TopicSources,
} from '../shared/topic-center';
import type { LibraryStore } from './library-store';
import type { PeerResearchStore } from './peer-research';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import { TopicMaterials } from './topic-materials';

const review = z.strictObject({
  evidence: z.string().max(4000), difference: z.string().max(4000),
  medicalReview: z.boolean(), confirmedAt: z.iso.datetime(),
});
const topicRecord = z.strictObject({
  v: z.literal(1), account_id: AccountId, id: z.uuid(), revision: z.number().int().positive(),
  fields: topicFields, refs: z.array(topicRef).max(100), titleSourceId: z.uuid().nullable(),
  stage: z.enum(['pool', 'queue']), review: review.nullable(), updatedAt: z.iso.datetime(),
  lastMutation: z.string().regex(/^[a-f0-9]{64}$/),
});
type TopicRecord = z.infer<typeof topicRecord>;
type TopicMethod = keyof typeof topicCommands;
type Input<M extends TopicMethod> = z.infer<(typeof topicCommands)[M]>;
export const topicCenterSpec = {
  name: 'dsh_studio_topics', version: 1, tables: { cards: { valueSchema: topicRecord } },
} as const;

const normalizedTitle = (title: string) => title.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');

function project(record: TopicRecord, materials: TopicMaterials): TopicCard {
  const refs = record.refs.map(ref => materials.view(ref));
  const invalid = refs.some(ref => ref.status !== 'current');
  const hidden = record.titleSourceId && !refs.some(row => row.ref.id === record.titleSourceId && row.status === 'current');
  const fields = { ...record.fields, title: hidden ? '' : record.fields.title };
  const problems: string[] = [];
  if (invalid) problems.push('来源授权、正文或同行笔记已变化，请重新选择并核对来源。');
  if (!fields.readers || !fields.angle) problems.push('请先补全目标读者与文章切入角度。');
  if (fields.medical && !refs.some(row => row.status === 'current' && row.category === 'evidence'))
    problems.push('涉及医学事实或数值判断，请先关联可核验的权威证据。');
  return {
    account_id: record.account_id, id: record.id, revision: record.revision,
    stage: record.stage, fields, refs, titleSourceId: record.titleSourceId, updatedAt: record.updatedAt,
    problems, related: [], review: invalid ? null : record.review, usable: false,
  };
}

function relatedTo(card: TopicCard, all: TopicCard[]) {
  const name = normalizedTitle(card.fields.title);
  const sources = new Set(card.refs.filter(row => row.status === 'current').map(row => row.ref.id));
  return all.flatMap(other => {
    if (other.id === card.id) return [];
    const sameName = !!name && normalizedTitle(other.fields.title) === name;
    if (!sameName && !other.refs.some(row => row.status === 'current' && sources.has(row.ref.id))) return [];
    return [{ id: other.id, title: other.fields.title, angle: other.fields.angle, sameName }];
  });
}

function finish(card: TopicCard, all: TopicCard[]) {
  card.related = relatedTo(card, all);
  if (card.related.some(other => other.sameName)) card.problems.push('当前账号已有同名选题，请先区分选题名称。');
  card.usable = card.stage === 'queue' && !!card.review && !card.problems.length;
  return card;
}

function assertRevision(record: TopicRecord | undefined, revision: number) {
  if ((record?.revision ?? 0) !== revision) throw Error('选题已被更新，请重新读取并核对修改');
}
function mutationId(method: TopicMethod, input: unknown) {
  return createHash('sha256').update(JSON.stringify([method, input])).digest('hex');
}

export class TopicCenterStore {
  private handle?: Promise<StorageDomainHandle>;
  constructor(
    private readonly domains: StorageDomainService,
    private readonly library: LibraryStore,
    private readonly research: PeerResearchStore,
    private readonly strategy: (id: string) => Promise<StoredStrategy | null>,
  ) {}

  private async table() {
    if (!this.handle) {
      this.handle = this.domains.open(topicCenterSpec);
      void this.handle.catch(() => { this.handle = undefined; });
    }
    return (await this.handle).table('cards');
  }

  private async records(account: string) {
    const table = await this.table();
    const records: TopicRecord[] = [];
    for (const key of table.keys()) {
      if (!key.startsWith(account + '.')) continue;
      const record = topicRecord.parse(table.get(key));
      if (record.account_id !== account || key !== account + '.' + record.id) throw Error('选题归属校验失败');
      records.push(record);
    }
    return records;
  }

  private async catalog(account: string) {
    const { items } = await this.library.list(account);
    const notes = await this.research.topicNotes(account, items);
    return new TopicMaterials(account, this.library, items, notes);
  }

  private async columns(account: string) {
    const stored = await this.strategy(account);
    return (stored?.strategy.columns ?? []).filter(column => column.active).map(({id, name}) => ({id, name}));
  }

  async sources(account: string): Promise<TopicSources> {
    const materials = await this.catalog(account);
    return { items: [...materials.options.values()], columns: await this.columns(account), unavailable: materials.unavailable };
  }

  private async details(card: TopicCard, materials: TopicMaterials) {
    const refs = [];
    for (const ref of card.refs) refs.push(await materials.withExcerpt(ref));
    return { ...card, refs };
  }

  async count(account: string) {
    return { count: (await this.records(account)).filter(row => row.stage === 'pool').length };
  }

  async list(account: string) {
    const records = await this.records(account);
    if (!records.length) return { items: [] };
    const materials = await this.catalog(account);
    const cards = records.map(record => project(record, materials));
    return { items: cards.map(card => finish(card, cards)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  }

  private async context(account: string, id: string) {
    const records = await this.records(account);
    const materials = await this.catalog(account);
    const prior = records.find(record => record.id === id);
    const others = records.filter(record => record !== prior).map(record => project(record, materials));
    const view = (record: TopicRecord) => finish(project(record, materials), others);
    return { prior, materials, view };
  }

  async read(account: string, id: string) {
    const { prior, materials, view } = await this.context(account, id);
    if (!prior) throw Error('当前账号中没有此选题');
    return this.details(view(prior), materials);
  }

  private async put(record: TopicRecord) {
    const checked = topicRecord.parse(record);
    await (await this.table()).put(checked.account_id + '.' + checked.id, checked);
  }

  async save(input: Input<'topic/save'>) {
    const { account_id: account, id, revision, fields, refs } = input;
    const { prior, materials, view } = await this.context(account, id);
    const digest = mutationId('topic/save', input);
    if (prior?.lastMutation === digest) return view(prior);
    assertRevision(prior, revision);
    if (!normalizedTitle(fields.title)) throw Error('请填写包含文字或数字的选题名称');
    if (new Set(refs.map(ref => ref.id)).size !== refs.length) throw Error('同一份资料只需选择一次');
    const selected = refs.map(ref => materials.view(ref));
    if (selected.some(row => row.status !== 'current')) throw Error('资料授权、版本或同行笔记已变化，请重新选择来源');
    if (fields.origin === 'peer' && !selected.some(row => row.category === 'peer'))
      throw Error('请选择已复核最新原文的同行笔记，或调整选题来源');
    if (fields.origin === 'library' && !selected.some(row => row.category !== 'peer'))
      throw Error('请选择本账号可用的本地资料，或调整选题来源');
    if (fields.columnId && fields.columnId !== prior?.fields.columnId &&
      !(await this.columns(account)).some(column => column.id === fields.columnId)) throw Error('请选择当前账号的启用栏目');

    // A copied question retains its provenance even if an older client omits the marker.
    const copied = selected.find(row => row.category === 'peer' && row.question === fields.title);
    const inherited = prior?.titleSourceId && (fields.title === prior.fields.title || input.titleSourceId === undefined)
      ? prior.titleSourceId : null;
    const titleSourceId = copied?.ref.id ?? inherited ?? input.titleSourceId ?? null;
    if (titleSourceId && !selected.some(row => row.category === 'peer' && row.ref.id === titleSourceId))
      throw Error('请重新选择带入题名的同行笔记，或清空后独立填写选题名称');
    const same = prior && JSON.stringify([fields, refs, titleSourceId]) ===
      JSON.stringify([prior.fields, prior.refs, prior.titleSourceId]);
    if (same) return view(prior);
    const next: TopicRecord = {
      v: 1, account_id: account, id, revision: revision + 1, fields, refs, titleSourceId,
      stage: 'pool', review: null, updatedAt: new Date().toISOString(), lastMutation: digest,
    };
    await this.put(next);
    return view(next);
  }

  async transition(method: 'topic/enqueue' | 'topic/withdraw', input: Input<'topic/enqueue' | 'topic/withdraw'>) {
    const { account_id: account, id, revision } = input;
    const { prior, materials, view } = await this.context(account, id);
    if (!prior) throw Error('当前账号中没有此选题');
    const digest = mutationId(method, input);
    const card = view(prior);
    if (prior.lastMutation === digest) {
      if (method === 'topic/enqueue' && !card.usable) throw Error(card.problems.join(' '));
      return card;
    }
    assertRevision(prior, revision);
    const next = { ...prior, revision: revision + 1, updatedAt: new Date().toISOString(), lastMutation: digest };
    if ('evidence' in input) {
      if (prior.stage !== 'pool') throw Error('选题已入队，请刷新清单');
      if (card.problems.length) throw Error(card.problems.join(' '));
      if (card.fields.medical && !input.medicalReview) throw Error('请单独确认医学出处、内容边界和适用范围');
      const checked = await this.details(card, materials);
      if (checked.refs.some(ref => !ref.excerpt)) throw Error('关联资料缺少可核验正文，请重新选择来源');
      next.stage = 'queue';
      next.review = { evidence: input.evidence, difference: input.difference,
        medicalReview: input.medicalReview, confirmedAt: next.updatedAt };
    } else {
      if (prior.stage !== 'queue') throw Error('选题已在候选池，请刷新清单');
      next.stage = 'pool';
    }
    await this.put(next);
    return view(next);
  }

  async close() {
    if (this.handle) await (await this.handle).close();
  }
}
