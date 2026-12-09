import { randomUUID } from 'node:crypto';
import { AccountId } from '../shared/accounts';
import {
  TITLE_BODY_LIMIT,
  isTitleEligible,
  parseTitleOutput,
  titleBatch,
  titleBatchMeta,
  titleCommands,
  titlePromptConfig,
  type TitleBatch,
  type TitleBatchMeta,
  type TitleBatchSummary,
  type TitleCandidate,
  type TitleMode,
  type TitlePromptConfig,
  type TitleReview,
  type TitleReviewInput,
  type TitleSelectInput,
} from '../shared/title-lab';
import type { KvTable, StorageDomainHandle, StorageDomainService } from './platform';

export const titleLabSpec = {
  name: 'dsh_studio_title_lab',
  version: 1,
  tables: { revisions: { valueSchema: titleBatch } },
} as const;

export const titlePromptConfigSpec = {
  name: 'dsh_studio_title_prompts',
  version: 1,
  tables: { configs: { valueSchema: titlePromptConfig } },
} as const;

function pending(reason = ''): TitleReview {
  return {
    fact: 'pending',
    risk: 'pending',
    fulfillment: 'pending',
    evidence: '',
    bodyLocation: '',
    bodyAnswer: '',
    reason,
  };
}

function checkReview(batch: TitleBatch, candidate: TitleCandidate, review: TitleReview) {
  const { fact, risk, fulfillment, evidence, reason, bodyLocation, bodyAnswer, bodyExcerpt } = review;
  if ([fact, risk, fulfillment].some((status) => status !== 'pending') && !reason)
    throw Error('请记录人工核验的依据或拦截理由');
  if (fact === 'passed' && !evidence) throw Error('事实通过前须填写可定位的原始证据');
  if (fulfillment === 'passed') {
    if (!bodyLocation || !bodyAnswer) throw Error('正文兑现通过前须填写正文位置及该段回答的问题');
    if (batch.input.kind === 'article') {
      if (!batch.input.text.trim() || (batch.input.articleId && !batch.articleRevision))
        throw Error('当前稿件不可用于核验，请恢复正文后重试');
      if (!(bodyExcerpt ? batch.input.text.includes(bodyExcerpt) : batch.input.text.includes(bodyLocation)))
        throw Error('正文位置未匹配，请提交当前正文中的原句');
    } else if (!bodyExcerpt) {
      throw Error('主题或原标题尚无正文，须补充实际正文原句后复核');
    }
  }
  if (fact !== 'passed' || risk !== 'passed' || fulfillment !== 'passed') return;
  if (candidate.eliminated) throw Error('候选已因核心事实或兑现问题淘汰');
  // An enrollment notice can establish recruitment status. It cannot establish efficacy.
  // Evaluate assertions clause by clause to avoid blocking an editorial warning or a question.
  const claims = candidate.text.normalize('NFKC').split(/[，,。；;！!？?]/u);
  const positive = claims.filter(
    (clause) =>
      !/(?:并非|并未|尚未|没有|不能|并不|不代表|不等于|无法|未证实|是否|能否|警惕|误区|当心)/u.test(clause),
  );
  if (positive.some((clause) => /(?:保证|包能|确保)(?:治愈|痊愈|根治)|百分之百治愈/u.test(clause)))
    throw Error('标题含有确定性的医疗效果保证，无法采用');
  const recruitmentOnly =
    /招募|募集|入组/u.test(evidence) &&
    !/(?:结果论文|结果报告|结果数据|研究论文|试验论文|期刊论文|结果表|对照试验报告)/u.test(evidence);
  if (
    recruitmentOnly &&
    positive.some((clause) =>
      /已(?:经)?(?:证实|证明).{0,10}(?:疗效|有效|治愈)|(?:疗效|有效率|治愈率)(?:已|达|为|高达|显著|明显)|(?:疗法|治疗|干预).{0,12}(?:确实有效|有效$|显著改善)|逆转(?:了)?(?:糖尿病|肾病)/u.test(
        clause,
      ),
    )
  )
    throw Error('招募材料无法支持疗效结论，请修订标题或补充原始研究结果');
}

function summary(batch: TitleBatch): TitleBatchSummary {
  return {
    id: batch.id,
    mode: batch.mode,
    revision: batch.revision,
    updatedAt: batch.updatedAt,
    inputLabel: batch.input.text.trim().split(/\r?\n/)[0].slice(0, 80) || '关联稿件',
  };
}

// A single append is the commit point. Older evidence, model ordering and manual decisions
// remain addressable even after the latest article, candidate or review changes.
export class TitleLabStore {
  private handle?: Promise<StorageDomainHandle>;
  private promptHandle?: Promise<StorageDomainHandle>;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly domains: StorageDomainService) {}

  private async table() {
    if (!this.handle) {
      this.handle = this.domains.open(titleLabSpec);
      void this.handle.catch(() => {
        this.handle = undefined;
      });
    }
    return (await this.handle).table('revisions');
  }

  private async promptTable() {
    if (!this.promptHandle) {
      this.promptHandle = this.domains.open(titlePromptConfigSpec);
      void this.promptHandle.catch(() => {
        this.promptHandle = undefined;
      });
    }
    return (await this.promptHandle).table('configs');
  }

  async readPromptConfig(mode: TitleMode): Promise<TitlePromptConfig | null> {
    await this.tail;
    const raw = (await this.promptTable()).get(mode);
    if (!raw) return null;
    const parsed = titlePromptConfig.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  savePromptConfig(config: TitlePromptConfig): Promise<TitlePromptConfig> {
    return this.serialize(async () => {
      const checked = titlePromptConfig.parse(config);
      await (await this.promptTable()).put(checked.mode, checked);
      return checked;
    });
  }

  clearPromptConfig(mode: TitleMode): Promise<void> {
    return this.serialize(async () => {
      await (await this.promptTable()).delete(mode);
    });
  }

  private serialize<T>(write: () => Promise<T>) {
    const result = this.tail.then(write);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private latest(table: KvTable<unknown>, accountId: string) {
    const rows = new Map<string, number>();
    const prefix = accountId + '.';
    for (const key of table.keys()) {
      if (!key.startsWith(prefix)) continue;
      const [batchId, n] = key.slice(prefix.length).split('.');
      const version = Number(n);
      if (version > (rows.get(batchId) ?? 0)) rows.set(batchId, version);
    }
    return rows;
  }

  private load(table: KvTable<unknown>, accountId: string, batchId: string, version?: number) {
    const revision = version ?? this.latest(table, accountId).get(batchId);
    const record = revision && table.get([accountId, batchId, revision].join('.'));
    if (!record) throw Error('当前账号中没有此标题批次或版本');
    const batch = titleBatch.parse(record);
    if (batch.id !== batchId || batch.account_id !== accountId || batch.revision !== revision)
      throw Error('标题批次归属或版本校验失败');
    return batch;
  }

  private async append(table: KvTable<unknown>, batch: TitleBatch) {
    const checked = titleBatch.parse(batch);
    const key = [checked.account_id, checked.id, checked.revision].join('.');
    if (table.get(key) !== undefined) throw Error('标题批次版本冲突，请刷新');
    await table.put(key, checked);
    return checked;
  }

  async list(accountId: string, allow?:(articleId:string)=>Promise<boolean>) {
    AccountId.parse(accountId);
    await this.tail;
    const table = await this.table();
    const rows:TitleBatchSummary[]=[];
    for(const [id,n] of this.latest(table,accountId)){
      const batch=this.load(table,accountId,id,n);
      if(!batch.input.articleId || !allow || await allow(batch.input.articleId))rows.push(summary(batch));
    }
    return rows.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
  }

  async read(accountId: string, batchId: string, revision?: number) {
    titleCommands['titles/read'].parse({ account_id: accountId, batchId, revision });
    await this.tail;
    return this.load(await this.table(), accountId, batchId, revision);
  }

  create(metadata: TitleBatchMeta, output: unknown) {
    return this.serialize(async () => {
      const meta = titleBatchMeta.parse(metadata);
      if (meta.input.articleId && (!meta.articleRevision || !meta.input.text.trim()))
        throw Error('关联稿件缺少正文或版本');
      if (!meta.input.articleId && meta.articleRevision !== null)
        throw Error('无关联稿件的输入不能指定稿件版本');
      const result = parseTitleOutput(meta.mode, meta.input, output);
      const now = new Date().toISOString();
      return this.append(await this.table(), {
        ...meta,
        ...result,
        id: randomUUID(),
        revision: 1,
        createdAt: now,
        updatedAt: now,
        selection: null,
        originalTexts: Object.fromEntries(result.candidates.map((c) => [c.id, c.text])),
        reviews: Object.fromEntries(result.candidates.map((c) => [c.id, pending()])),
      });
    });
  }

  private async change(
    accountId: string,
    batchId: string,
    expected: number | undefined,
    update: (current: TitleBatch) => TitleBatch | null,
  ) {
    return this.serialize(async () => {
      const table = await this.table();
      const current = this.load(table, accountId, batchId);
      if (expected !== undefined && current.revision !== expected)
        throw Error('标题批次版本冲突，请重新读取后复核');
      const next = update(current);
      if (!next) return current;
      return this.append(table, {
        ...next,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  refreshSource(
    accountId: string,
    batchId: string,
    source: { articleRevision: string | null; text: string },
  ) {
    return this.change(accountId, batchId, undefined, (current) => {
      if (!current.input.articleId) return null;
      const text = source.articleRevision && source.text.length <= TITLE_BODY_LIMIT ? source.text : '';
      if (current.articleRevision === source.articleRevision && current.input.text === text) return null;
      const reason = text ? '关联稿件已更新，请重新核验' : '关联稿件已删除、正文为空或超出长度限制';
      return {
        ...current,
        articleRevision: source.articleRevision,
        input: { ...current.input, text },
        selection: null,
        reviews: Object.fromEntries(current.candidates.map((c) => [c.id, pending(reason)])),
      };
    });
  }

  review(payload: TitleReviewInput) {
    const input = titleCommands['titles/review'].parse(payload);
    return this.change(input.account_id, input.batchId, input.revision, (current) => {
      const candidate = current.candidates.find((c) => c.id === input.candidateId);
      if (!candidate) throw Error('候选不在当前批次内');
      if (input.text !== undefined) {
        const text = input.text;
        if (text === candidate.text) return null;
        const normalized = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase();
        if (current.candidates.some((c) => c.id !== candidate.id && normalized(c.text) === normalized(text)))
          throw Error('同批次已存在相同标题');
        return {
          ...current,
          candidates: current.candidates.map((c) => (c.id === candidate.id ? { ...c, text } : c)),
          reviews: { ...current.reviews, [candidate.id]: pending('标题已修改，请重新核验') },
          selection: current.selection?.candidateId === candidate.id ? null : current.selection,
        };
      }
      const review = input.review!;
      checkReview(current, candidate, review);
      const next = {
        ...current,
        reviews: { ...current.reviews, [candidate.id]: { ...review, reviewedAt: new Date().toISOString() } },
      };
      if (next.selection?.candidateId === candidate.id && !isTitleEligible(next, candidate.id))
        next.selection = null;
      return next;
    });
  }

  select(payload: TitleSelectInput) {
    const input = titleCommands['titles/select'].parse(payload);
    return this.change(input.account_id, input.batchId, input.revision, (current) => {
      if (!isTitleEligible(current, input.candidateId))
        throw Error('采用前必须完成人工事实、风险、正文兑现三项核验');
      const candidate = current.candidates.find((row) => row.id === input.candidateId)!;
      checkReview(current, candidate, current.reviews[input.candidateId]);
      return {
        ...current,
        selection: {
          candidateId: input.candidateId,
          batchRevision: current.revision,
          reviewedAt: current.reviews[input.candidateId].reviewedAt!,
          reason: input.reason,
        },
      };
    });
  }

  async close() {
    await this.tail;
    if (this.handle) await (await this.handle).close();
    if (this.promptHandle) await (await this.promptHandle).close();
  }
}
