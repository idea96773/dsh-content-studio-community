import { createHash } from 'node:crypto';
import { z } from 'zod';
import { redactLogText, truncateMessage } from '../shared/redaction';
import { AccountId } from '../shared/accounts';
import { topicRef, sameTopicRef, type TopicCard } from '../shared/topic-center';
import { writingCommands, writingFields, type WritingDetail, type WritingFields, type WritingSummary } from '../shared/writing-brief';
import type { LibraryRights } from '../shared/library';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import type { TopicCenterStore } from './topic-center';
import type { LibraryStore } from './library-store';

const version = z.number().int().positive();
const briefErrorMessage = (text: string) => truncateMessage(redactLogText(text));
export const attemptRecord = z.strictObject({
  runId: z.string().min(1), revision: version, topicRevision: version,
  refs: z.array(topicRef), status: z.enum(['queued','running','succeeded','failed','cancelled','interrupted']),
  articleId: z.string().optional(), message: z.string().transform(briefErrorMessage).optional(),
});
const recordSchema = z.strictObject({
  v: z.literal(1), account_id: AccountId, id: z.uuid(), revision: version, topicRevision: version,
  refs: z.array(topicRef), fields: writingFields, confirmedAt: z.iso.datetime().nullable(),
  lastMutation: z.string(), attempts: z.array(attemptRecord),
});
export type BriefRecord = z.infer<typeof recordSchema>;
export type AttemptRecord = z.infer<typeof attemptRecord>;
export const writingBriefSpec = {
  name: 'dsh_studio_writing_briefs', version: 1, tables: { briefs: { valueSchema: recordSchema } },
} as const;
function initialFields(card?: TopicCard): WritingFields {
  return {
    question: card?.refs.find(ref => ref.question)?.question ?? '',
    boundary: card?.review?.evidence ?? '', title: '', outline: [],
  };
}
export function matchesTopic(record: Pick<BriefRecord,'refs'|'topicRevision'>, card: TopicCard) {
  return card.usable && card.revision === record.topicRevision && card.refs.length === record.refs.length &&
    record.refs.every((ref, index) => sameTopicRef(ref, card.refs[index].ref));
}
type EditMethod = 'brief/adopt' | 'brief/save' | 'brief/confirm';
type EditInput = z.infer<(typeof writingCommands)[EditMethod]>;

export class WritingBriefStore {
  private handle?: Promise<StorageDomainHandle>;
  constructor(private readonly domains: StorageDomainService, readonly topics: TopicCenterStore, private readonly library: LibraryStore) {}

  private async table() {
    if (!this.handle) {
      this.handle = this.domains.open(writingBriefSpec);
      void this.handle.catch(() => { this.handle = undefined; });
    }
    return (await this.handle).table('briefs');
  }
  private parse(raw: unknown, account: string, id: string) {
    const record = recordSchema.parse(raw);
    if (record.account_id !== account || record.id !== id) throw Error('任务书归属校验失败');
    return record;
  }
  async record(account: string, id: string) {
    const raw = (await this.table()).get(account + '.' + id);
    return raw === undefined ? undefined : this.parse(raw, account, id);
  }
  async records(account: string) {
    const records = new Map<string, BriefRecord>();
    for (const [key, raw] of (await this.table()).entries()) {
      if (!key.startsWith(account + '.')) continue;
      const id = key.slice(account.length + 1);
      records.set(id, this.parse(raw, account, id));
    }
    return records;
  }
  async put(record: BriefRecord) {
    await (await this.table()).put(record.account_id + '.' + record.id, recordSchema.parse(record));
  }
  async rights(account: string, card: TopicCard) {
    const rights: Record<string, LibraryRights> = {};
    if (!card.refs.length) return rights;
    const items = (await this.library.list(account)).items;
    for (const source of card.refs) {
      const item = items.find(item => item.id === source.ref.id);
      if (item) rights[item.id] = item.rights;
    }
    return rights;
  }
  summary(card: TopicCard, record?: BriefRecord): WritingSummary {
    const current = record ? matchesTopic(record, card) : card.usable;
    const attempt = record?.attempts.findLast(attempt => attempt.revision === record.revision);
    return { id: card.id, topicRevision: card.revision, revision: record?.revision ?? 0,
      title: current ? card.fields.title : '', usable: card.usable,
      status: !current ? 'stale' : record?.confirmedAt ? 'confirmed' : record ? 'draft' : 'new',
      ...(current && attempt ? { attempt: { runId: attempt.runId, status: attempt.status,
        ...(attempt.articleId ? { articleId: attempt.articleId } : {}), ...(attempt.message ? {message: briefErrorMessage(attempt.message)} : {}) } } : {}),
    };
  }
  async list(account: string) {
    const records = await this.records(account);
    const { items } = await this.topics.list(account);
    return { items: items.filter(card => card.stage === 'queue' || records.has(card.id))
      .map(card => this.summary(card, records.get(card.id))) };
  }
  async read(account: string, id: string): Promise<WritingDetail> {
    const card = await this.topics.read(account, id);
    const record = await this.record(account,id);
    const summary = this.summary(card, record);
    const current = summary.status !== 'stale';
    return { ...summary, fields: current ? record?.fields ?? initialFields(card) : initialFields(),
      confirmedAt: current ? record?.confirmedAt ?? null : null,
      card: current ? {fields: card.fields, refs: card.refs, review: card.review} : null,
      rights: current ? await this.rights(account,card) : {},
    };
  }
  async edit(method: EditMethod, input: EditInput) {
    const { account_id: account, id, topicRevision, revision } = input;
    const card = await this.topics.read(account, id);
    if (!card.usable || card.revision !== topicRevision) throw Error('选题或资料已变化，请返回选题中心核对');
    const prior = await this.record(account, id);
    const digest = createHash('sha256').update(JSON.stringify([method,input])).digest('hex');
    if (prior?.lastMutation === digest && matchesTopic(prior,card)) return this.read(account,id);
    if ((prior?.revision ?? 0) !== revision) throw Error('任务书已被更新，请重新读取并核对修改');
    const current = !prior || matchesTopic(prior,card);
    if (method === 'brief/adopt' ? current : !current) throw Error('请先核对并明确采用新的选题修订');
    const fields = 'fields' in input ? input.fields : initialFields(card);
    const confirming = method === 'brief/confirm';
    if (confirming && (!fields.question || !fields.boundary)) throw Error('确认前请填写作者要回答的问题和内容边界');
    const unchanged = prior && current && JSON.stringify(prior.fields) === JSON.stringify(fields);
    if (unchanged && (!confirming || prior.confirmedAt)) return this.read(account,id);
    await this.put({ v:1, account_id: account, id, revision: revision + 1, topicRevision,
      fields, refs: card.refs.map(source => source.ref), confirmedAt: confirming ? new Date().toISOString() : null,
      lastMutation: digest, attempts: prior?.attempts ?? [] });
    return this.read(account,id);
  }
  async close() {
    if (this.handle) await (await this.handle).close();
  }
}
