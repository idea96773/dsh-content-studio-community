import { allowsImageRecipients } from '../shared/library';
import { randomUUID } from 'node:crypto';
import type { LibraryRights } from '../shared/library';
import type { RunParams } from '../shared/contract';
import type { TopicCard } from '../shared/topic-center';
import type { WritingStartItem, WritingStartResult } from '../shared/writing-brief';
import { matchesTopic, type AttemptRecord, type BriefRecord, type WritingBriefStore } from './writing-brief';
import type { WeWriteService } from './service';

export type WritingSkill = { name: string; version: string | number; instructions: string };
export type ArticlePurpose = 'local'|'deliver'|'visual'|'image'|'model'|'generation';
export interface WritingAccess {
  active(id: string): void;
  activeRun?(id: string): void;
  writer(id: string): Promise<WeWriteService>;
  writingSkills?(id: string): Promise<WritingSkill[]>;
  serialize<T>(task: () => Promise<T>): Promise<T>;
}
const terminalFailure = (status: string) => ['failed','cancelled','interrupted'].includes(status);
export function modelRight(provider?: string): 'openai' | 'deepseek' | undefined {
  if (provider === 'deepseek' || provider === 'deepseek-account') return 'deepseek';
  if (provider === 'openai' || provider === 'openai-account') return 'openai';
}
function validateSources(card: TopicCard, rights: Record<string, LibraryRights>, provider?: string) {
  const right = modelRight(provider);
  if (card.refs.some(({ref}) => !right || !rights[ref.id]?.local || !rights[ref.id][right])) {
    throw Error('随题资料未授权发送给当前模型。请在资料库核对模型授权，再重新核对选题与任务书。');
  }
}
function generationParams(record: BriefRecord, card: TopicCard, rights: Record<string, LibraryRights>,
  skills: WritingSkill[], llm: RunParams['llm']): RunParams {
  const { question, boundary, title, outline } = record.fields;
  const { readers, angle, format, medical } = card.fields;
  const editorial = [
    '编辑确认的写作任务书', '目标读者：' + readers, '切入角度：' + angle, '内容形式：' + format,
    '作者要回答的问题：' + question, '内容边界：' + boundary,
    '核对依据与适用范围：' + card.review!.evidence, '与旧题的区别：' + card.review!.difference,
    ...(medical ? ['医学内容须由人工审核。不补造数字、出处或诊疗建议。'] : []),
    ...card.refs.map(({ ref, excerpt }, index) =>
      rights[ref.id].quote ? `可引用材料 ${index + 1}（正文 v${ref.version}${ref.paragraph ? ' 第 ' + ref.paragraph + ' 段' : ''}）：\n${excerpt}`
        : `材料 ${index + 1} 仅供理解，成稿不得直接引用或标注其为外部出处。\n${excerpt}`),
    ...skills.map(skill => `本账号写作方法《${skill.name}》v${skill.version}\n${skill.instructions}`),
  ].join('\n');
  return { topicMode: 'fixed', topic: card.fields.title, imageCount: 0, llm,
    brief: { editorial, ...(title ? {title} : {}), ...(outline.length ? {outline} : {}) } };
}

export class WritingBriefRuns {
  constructor(private readonly store: WritingBriefStore, private readonly access: WritingAccess) {}
  private async context(account: string, item: WritingStartItem, provider?: string) {
    const record = await this.store.record(account, item.id);
    if (!record?.confirmedAt || record.revision !== item.revision) throw Error('请重新读取并确认当前任务书版本');
    const card = await this.store.topics.read(account, item.id);
    if (!matchesTopic(record,card)) throw Error('选题或资料已变化，请重新核对后再发起写作');
    const rights = await this.store.rights(account,card);
    validateSources(card,rights,provider);
    return { record, card, rights };
  }
  private async reconcile(record: BriefRecord, attempt: AttemptRecord, service: WeWriteService) {
    if (attempt.status !== 'queued' && attempt.status !== 'running') return;
    let changed: Partial<AttemptRecord>;
    try {
      const run = service.runDetail({runId: attempt.runId});
      changed = {status: run.status, ...(run.articleId ? {articleId:run.articleId} : {}),
        ...(run.error ? {message:`[${run.error.code}] ${run.error.message}`} : {})};
    } catch (error) {
      if ((error as {code?: string}).code !== 'run-not-found') throw error;
      changed = {status:'interrupted', message:'写作进程已中断，请重试此项'};
    }
    if (Object.entries(changed).every(([k,v]) => attempt[k as keyof AttemptRecord] === v)) return;
    Object.assign(attempt,changed);
    await this.store.put(record);
  }
  async refresh(account: string, records: BriefRecord[]) {
    const pending = records.filter(r => r.attempts.some(a => a.status === 'running' || a.status === 'queued'));
    if (!pending.length) return;
    const service = await this.access.writer(account);
    for (const record of pending) for (const attempt of record.attempts) await this.reconcile(record,attempt,service);
  }
  async start(account: string, item: WritingStartItem, scheduleId?: string): Promise<WritingStartResult> {
    const service = await this.access.writer(account);
    const llm = {...service.settings.llmDefault};
    const {record, card, rights} = await this.context(account,item,llm.provider);
    const prior = record.attempts.findLast(attempt => attempt.revision === item.revision);
    if (prior) {
      await this.reconcile(record,prior,service);
      if (!item.retryRunId || item.retryRunId !== prior.runId || !terminalFailure(prior.status))
        return {id:item.id, attempt:this.store.summary(card,record).attempt};
    } else if (item.retryRunId) throw Error('无可重试的运行记录，请刷新任务清单');
    if (!llm.provider || !llm.model) throw Error('请先在模型设置中选择供应商与模型');
    const skills = await this.access.writingSkills?.(account) ?? [];
    const params = generationParams(record,card,rights,skills,llm);
    const runId = 'run_' + randomUUID().replaceAll('-','').slice(0,12);
    const attempt: AttemptRecord = {runId, status:'queued', revision:record.revision, topicRevision:record.topicRevision, refs:record.refs};
    record.attempts.push(attempt);
    // Persist the reservation before any model side effect; only an explicit retry can replace it.
    await this.store.put(record);
    service.startRun({ trigger:scheduleId ? 'schedule' : 'manual', ...(scheduleId ? {scheduleId} : {}), params, runId,
      beforeModelCall: () => this.access.serialize(async () => {
        (this.access.activeRun ?? this.access.active)(account);
        await this.context(account,item,llm.provider);
      }),
      withResultAccess: write => this.access.serialize(async () => {
        await this.context(account,item,llm.provider);
        return write();
      }),
    });
    void service.runCompletion(runId).then(() => this.access.serialize(async () => {
      const latest = await this.store.record(account,item.id);
      const own = latest?.attempts.find(attempt => attempt.runId === runId);
      if (latest && own) await this.reconcile(latest,own,service);
    })).catch(() => { /* The next account read reconciles a pending reservation. */ });
    return {id:item.id, attempt:this.store.summary(card,record).attempt};
  }
  async hiddenRecords(account: string, service: WeWriteService) {
    const articleIds = new Set<string>(), runIds = new Set<string>();
    const records = [...(await this.store.records(account)).values()].filter(r => r.attempts.length);
    if (!records.length) return {articleIds,runIds};
    const {items} = await this.store.topics.list(account);
    const topics = new Map(items.map(card => [card.id,card]));
    for (const record of records) {
      const card = topics.get(record.id);
      for (const attempt of record.attempts) {
        if (card && matchesTopic(attempt,card)) continue;
        runIds.add(attempt.runId);
        if (attempt.articleId) articleIds.add(attempt.articleId);
      }
    }
    if (runIds.size) for (const article of service.listArticles()) {
      if (service.currentRevisionRuns(article.id).some(run => run && runIds.has(run))) articleIds.add(article.id);
    }
    for (const run of service.listRuns()) if (run.articleId && articleIds.has(run.articleId)) runIds.add(run.id);
    return {articleIds,runIds};
  }
  async allowedHistoryRuns(account: string, service: WeWriteService, articleId: string) {
    // Immutable direct imports have no generation run. The account library separately checks their source version.
    const allowed = new Set(service.revisionRuns(articleId));
    const records = await this.store.records(account);
    const relevant = [...records.values()].filter(record => record.attempts.some(row => allowed.has(row.runId)));
    if (!relevant.length) return allowed;
    // The topic list already checks current source versions and local read permission.
    const {items} = await this.store.topics.list(account);
    const cards = new Map(items.map(card => [card.id,card]));
    for (const record of relevant) {
      const card = cards.get(record.id);
      for (const attempt of record.attempts) {
        if (!card || !matchesTopic(attempt,card)) allowed.delete(attempt.runId);
      }
    }
    return allowed;
  }
  async canDeliverArticle(account: string, articleId: string, purpose: ArticlePurpose = 'deliver', explicitProvider?: string) {
    const records = await this.store.records(account);
    if (!records.size) return true;
    const service = await this.access.writer(account);
    const dependencies = new Set(service.currentRevisionRuns(articleId));
    for (const record of records.values()) {
      const relevant = record.attempts.filter(a => a.articleId === articleId || dependencies.has(a.runId));
      if (!relevant.length) continue;
      const card = await this.store.topics.read(account,record.id);
      const rights = await this.store.rights(account,card);
      for (const attempt of relevant) {
        if (!matchesTopic(attempt,card)) return false;
        const permitted = attempt.refs.every(ref => {
          const r = rights[ref.id];
          if (!r?.local) return false;
          if (purpose === 'local') return true;
          if (purpose === 'generation') {
            const key = modelRight(explicitProvider ?? service.settings.llmDefault.provider);
            return Boolean(key && r[key]);
          }
          if (!r.quote) return false;
          if (purpose === 'model') {
            const key = modelRight(explicitProvider ?? service.settings.llmDefault.provider);
            return Boolean(key && r[key]);
          }
          if (purpose !== 'deliver' && !r.visual) return false;
          if (purpose === 'image' && explicitProvider) return allowsImageRecipients(r, [explicitProvider]);
          // Images may fall back across the configured chain. Every possible recipient needs explicit rights.
          const providers = service.settings.imageProviders;
          return purpose !== 'image' || allowsImageRecipients(r, providers.map(p => p.providerId));
        });
        if (!permitted) return false;
      }
    }
    return true;
  }
}
