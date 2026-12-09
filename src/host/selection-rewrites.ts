import { randomUUID } from 'node:crypto';
import { rewriteCandidate, type GenerateRewrite, type RewriteDecision, type RewriteReceipt, type StoredRewrite } from '../shared/article-rewrite';
import { isDeletedArticle, type ArticleRecord } from './domain';
import { checkArticleTimestamp, nextArticleTimestamp, recordRevision } from './manuscript-versions';
import type { KvTable } from './platform';
import { WewriteServiceError } from './service-errors';
import { articleToDetail } from './views';

type ArticleHead = Pick<ArticleRecord, 'markdown' | 'updatedAt'>;

function splitsSurrogate(text: string, at: number) {
  return /[\uD800-\uDBFF]/u.test(text.charAt(at - 1)) && /[\uDC00-\uDFFF]/u.test(text.charAt(at));
}

export function checkSelectedText(article: ArticleHead, from: number, to: number, original: string) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from >= to ||
      to > article.markdown.length || splitsSurrogate(article.markdown, from) || splitsSurrogate(article.markdown, to) ||
      article.markdown.slice(from, to) !== original) {
    throw new WewriteServiceError('rewrite-selection-conflict', '选区与当前母稿不一致，请重新划选原文。');
  }
}

// Compare ordered occurrences, including duplicates and the association between a number and its unit.
const decimal = /[-+−]?\d+(?:[.,]\d+)*/gu;
const unit = /(?<![a-z])(?:mmol\/L|μmol\/L|mg\/dL|mg\/kg|mL\/min(?:\/1\.73m[²2])?|mmHg|mmol|μmol|mcg|[μµu]g|mg|mL|kg|kcal|IU|mm|cm|g|L|°C)(?![a-z])|[%‰℃]|毫摩尔|微摩尔|毫克|微克|千克|公斤|毫升|毫米汞柱|摄氏度|小时|分钟|个月|毫秒|克|升|天|周|月|年|岁|次|片|单位/giu;
const quantified = new RegExp(decimal.source + '\\s*(?:' + unit.source + ')', 'giu');
const limit = /不低于|不高于|不超过|不得超过|不宜超过|至少|至多|大于等于|小于等于|大于|小于|超过|低于|高于|以上|以下|以内|仅限|仅适用|仅|可能|通常|一般|必须|应当|建议|禁忌|禁用|慎用|不宜|不得|不能|不推荐|不建议|不适用|除外|除了|每日|每天|每周|每月|餐前|餐后|空腹|成人|儿童|孕妇|老年人|[<>]=?|[≥≤≈±]/gu;
const citation = /\[\^?[^\]\n]+\](?:\([^\s)]+\))?|【[^】\n]+】|[［〔][^］〕\n]+[］〕]|https?:\/\/[^\s）)]+|(?:doi\s*:\s*)?10\.\d{4,9}\/[\w./()-]+|PMID\s*[:：]?\s*\d+|《[^》\n]+》/giu;

export function rewriteFactWarnings(original: string, candidate: string) {
  const groups: [string, RegExp][] = [
    ['数值', decimal], ['数值与单位', quantified], ['单位', unit], ['适用条件或限定词', limit], ['引文或出处', citation],
  ];
  const tokens = (text: string, pattern: RegExp) => text.normalize('NFKC').match(pattern) ?? [];
  return groups.flatMap(([label, pattern]) => {
    const before = tokens(original, pattern), after = tokens(candidate, pattern);
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [
      `${label}发生变化：${before.join('、') || '无'} → ${after.join('、') || '无'}`,
    ];
  });
}

export class SelectionRewrites {
  constructor(private readonly articles: KvTable<ArticleRecord>, private readonly accountId: string | null,
    private readonly serialize: <T>(fn: () => Promise<T>) => Promise<T>, private readonly now: () => string) {}

  private read(id: string) {
    const record = this.articles.get(id);
    if (!record || isDeletedArticle(record)) throw new WewriteServiceError('article-not-found', '当前账号中没有这篇母稿。');
    return record;
  }

  history(articleId: string) {
    const entries = this.read(articleId).selectionRewrites ?? [];
    return { entries: entries.filter(row => row.accountId === this.accountId).map(row => ({
      candidateId: row.candidateId, articleId, accountId: this.accountId, from: row.from, to: row.to,
      expectedUpdatedAt: row.expectedUpdatedAt, state: row.state, createdAt: row.createdAt,
      appliedAt: row.appliedAt, rejectedAt: row.rejectedAt, undoneAt: row.undoneAt,
      reviewedFacts: row.reviewedFacts, warnings: row.factGuardWarnings.length,
    })) };
  }

  source(input: GenerateRewrite) {
    const article = this.read(input.articleId);
    checkArticleTimestamp(article, input.expectedUpdatedAt);
    checkSelectedText(article, input.from, input.to, input.text);
    return {
      title: article.title.slice(0, 200), text: input.text, instruction: input.instruction,
      contextBefore: article.markdown.slice(Math.max(0, input.from - 300), input.from),
      contextAfter: article.markdown.slice(input.to, input.to + 300),
    };
  }

  candidateProvider(articleId:string,candidateId:string){
    const entry=this.read(articleId).selectionRewrites?.find(row=>row.accountId===this.accountId && row.candidateId===candidateId);
    return entry?.sourceProvider;
  }
  saveCandidate(input: GenerateRewrite, text: string, signal?: AbortSignal, sourceProvider?:string) {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      const article = this.read(input.articleId);
      checkArticleTimestamp(article, input.expectedUpdatedAt);
      checkSelectedText(article, input.from, input.to, input.text);
      const candidate = rewriteCandidate.parse({
        candidateId: randomUUID(), accountId: this.accountId, articleId: article.id,
        expectedUpdatedAt: article.updatedAt, from: input.from, to: input.to, original: input.text, text,
        factGuardWarnings: rewriteFactWarnings(input.text, text),
      });
      const entry: StoredRewrite = { ...candidate, ...(sourceProvider && {sourceProvider}), createdAt: this.now(), state: 'pending' };
      await this.articles.put(article.id, { ...article, selectionRewrites: [...(article.selectionRewrites ?? []), entry] });
      return candidate;
    });
  }

  decide(input: RewriteDecision): Promise<RewriteReceipt> {
    return this.serialize(async () => {
      const article = this.read(input.articleId);
      const entries = article.selectionRewrites ?? [];
      const prior = entries.find(row => row.candidateId === input.candidateId && row.articleId === article.id && row.accountId === this.accountId);
      if (!prior) throw new WewriteServiceError('rewrite-not-found', '本篇母稿没有这条改写候选。');
      const undo = input.action === 'undo';
      const base = undo ? prior.appliedAt : prior.expectedUpdatedAt;
      if (input.expectedUpdatedAt !== base) throw new WewriteServiceError('rewrite-version-conflict', '请求版本与候选绑定版本不一致。');
      const state = undo ? 'undone' : input.action === 'reject' ? 'rejected' : 'applied';
      // A lost acknowledgement can safely retry the same transition.
      if (prior.state === state && (state === 'rejected' || article.updatedAt === (undo ? prior.undoneAt : prior.appliedAt))) {
        return { candidateId: prior.candidateId, state, article: articleToDetail(article) };
      }
      if (prior.state !== (undo ? 'applied' : 'pending')) throw new WewriteServiceError('rewrite-state-conflict', '候选状态已变化，请重新核对。');

      let next = article;
      let updated: StoredRewrite;
      if (input.action === 'reject') {
        updated = { ...prior, state: 'rejected', rejectedAt: this.now() };
      } else {
        checkArticleTimestamp(article, base);
        const selected = undo ? prior.text : prior.original;
        checkSelectedText(article, prior.from, prior.from + selected.length, selected);
        if (!undo && prior.text === prior.original) {
          throw new WewriteServiceError('rewrite-unchanged', '模型返回内容与选段相同，母稿已保留。');
        }
        if (input.action === 'apply' && prior.factGuardWarnings.length && !input.reviewedFacts && input.mode!=='pending-external-review') {
          throw new WewriteServiceError('rewrite-review-required', '请先核对候选中的医学事实变化，再接受改写。');
        }
        const markdown = article.markdown.slice(0, prior.from) + (undo ? prior.original : prior.text) + article.markdown.slice(prior.from + selected.length);
        const updatedAt = nextArticleTimestamp(this.now(), article.updatedAt);
        next = recordRevision({ ...article, markdown, updatedAt, contentAt: undefined, status: 'editing' }, article, 'edit');
        updated = undo ? { ...prior, state: 'undone', undoneAt: updatedAt } :
          { ...prior, state: 'applied', appliedAt: updatedAt, reviewedFacts: input.action === 'apply' && !!input.reviewedFacts };
      }
      const saved = { ...next, selectionRewrites: entries.map(row => row === prior ? updated : row) };
      await this.articles.put(article.id, saved);
      return { candidateId: prior.candidateId, state, article: articleToDetail(saved) };
    });
  }
}
