import { createHash } from 'node:crypto';
import {
  V3_DIST_PLATFORMS,
  v3DistributionCommands,
  v3DistributionRecordSchema,
  type V3ChannelStatus,
  type V3DistPlatform,
  type V3DistributionCommand,
  type V3DistributionRecord,
  type V3DistributionView,
} from '../shared/v3-distribution';
import type { ArticleDetail } from '../shared/contract';
import { assertBusinessData } from './credential-write-guard';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import type { WeWriteService } from './service';
import { WewriteServiceError } from './service-errors';

export const distributionDomain = {
  name: 'dsh_studio_v3_distribution',
  version: 1,
  tables: {
    records: { valueSchema: v3DistributionRecordSchema },
  },
} as const;

export interface DistributionAccess {
  active(account: string): void;
  lock<T>(fn: () => Promise<T>): Promise<T>;
  writer(account: string): Promise<WeWriteService>;
  audience(account: string): Promise<string>;
  allowsArticle(account: string, articleId: string, purpose: 'local' | 'generation', provider?: string): Promise<boolean>;
  now?: () => Date;
}

const recKey = (account: string, articleId: string) => `${account}.${articleId}`;
const conflict = () => new WewriteServiceError('distribution-conflict', '多渠道分发草稿已更新，请刷新后再操作');

export function distributionSourceVersion(article: Pick<ArticleDetail, 'title' | 'markdown'>): string {
  return createHash('sha256')
    .update(JSON.stringify([article.title, article.markdown]))
    .digest('hex');
}

function emptyRecord(account: string, articleId: string, updatedAt: string): V3DistributionRecord {
  return {
    account_id: account,
    articleId,
    revision: 0,
    drafts: {},
    updatedAt,
  };
}

export class V3DistributionService {
  private domain?: Promise<StorageDomainHandle>;
  constructor(
    private readonly domains: StorageDomainService,
    private readonly access: DistributionAccess,
  ) {}

  private open() {
    this.domain ??= this.domains.open(distributionDomain).catch((error: unknown) => {
      this.domain = undefined;
      throw error;
    });
    return this.domain;
  }

  private nowIso(): string {
    return (this.access.now ? this.access.now() : new Date()).toISOString();
  }

  private async getStored(account: string, articleId: string): Promise<V3DistributionRecord | undefined> {
    const raw = (await this.open()).table('records').get(recKey(account, articleId));
    return raw === undefined ? undefined : v3DistributionRecordSchema.parse(raw);
  }

  private async putStored(record: V3DistributionRecord): Promise<void> {
    await (await this.open())
      .table('records')
      .put(recKey(record.account_id, record.articleId), v3DistributionRecordSchema.parse(record));
  }

  async progress(account:string,article:ArticleDetail){
    const record=await this.getStored(account,article.id);
    const drafts=Object.values(record?.drafts ?? {});
    const version=distributionSourceVersion(article);
    const current=drafts.filter(d=>d.sourceVersion===version);
    return {preparedChannels:current.length,exportedChannels:current.filter(d=>d.exportedAt && d.exportedAt>=d.updatedAt).length,
      staleChannels:drafts.length-current.length};
  }

  private async checkAccess(account: string, articleId: string, purpose: 'local' | 'generation', provider?: string) {
    if (!(await this.access.allowsArticle(account, articleId, purpose, provider))) {
      throw new WewriteServiceError('source-rights-required', '当前稿件关联的来源授权已变化，请重新核对后再分发');
    }
  }

  private buildView(
    writer: WeWriteService,
    article: ArticleDetail,
    record: V3DistributionRecord,
  ): V3DistributionView {
    const sourceVersion = distributionSourceVersion(article);
    const statuses = {} as Record<V3DistPlatform, V3ChannelStatus>;
    for (const p of V3_DIST_PLATFORMS) {
      const draft = record.drafts[p];
      if (!draft) statuses[p] = 'empty';
      else if (draft.sourceVersion !== sourceVersion) statuses[p] = 'stale';
      else statuses[p] = 'ready';
    }
    const llm = writer.settings.llmDefault;
    const textModelReady = Boolean(llm.provider && llm.model);
    return {
      record,
      sourceVersion,
      statuses,
      article: {
        id: article.id,
        title: article.title,
        digest: article.digest,
        theme: article.theme,
        updatedAt: article.updatedAt,
        charCount: article.markdown.replace(/\s+/g, '').length,
        hasCover: Boolean(article.coverImageId),
        layoutRevision: article.layout?.revision ?? 0,
      },
      textModelReady,
      activeTextModel: textModelReady ? `${llm.provider} / ${llm.model}` : null,
    };
  }

  async dispatch(method: V3DistributionCommand, raw: unknown, signal: AbortSignal): Promise<V3DistributionView> {
    if (method === 'v3/distribution/adapt') {
      return this.runAdapt(v3DistributionCommands[method].parse(raw), signal);
    }

    return this.access.lock(async () => {
      signal.throwIfAborted();
      if (method === 'v3/distribution/read') {
        const req = v3DistributionCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const stored = (await this.getStored(req.account_id, req.articleId)) ?? emptyRecord(req.account_id, req.articleId, this.nowIso());
        return this.buildView(writer, article, stored);
      }

      if (method === 'v3/distribution/save') {
        const req = v3DistributionCommands[method].parse(raw);
        assertBusinessData(req);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const current = (await this.getStored(req.account_id, req.articleId)) ?? emptyRecord(req.account_id, req.articleId, this.nowIso());
        if (current.revision !== req.revision) throw conflict();
        const prev = current.drafts[req.platform];
        const version = distributionSourceVersion(article);
        const originalLink = req.platform === 'xhs' ? '' : req.originalLink;
        const unchanged = prev?.sourceVersion === version && prev.title === req.title && prev.body === req.body &&
          prev.coverHook === req.coverHook && prev.originalLink === originalLink && JSON.stringify(prev.tags) === JSON.stringify(req.tags);
        const ts = this.nowIso();
        const next: V3DistributionRecord = {
          ...current,
          revision: current.revision + 1,
          updatedAt: ts,
          drafts: {
            ...current.drafts,
            [req.platform]: {
              platform: req.platform,
              title: req.title,
              body: req.body,
              tags: req.tags,
              coverHook: req.coverHook,
              originalLink,
              sourceVersion: version,
              updatedAt: unchanged ? prev.updatedAt : ts,
              ...(unchanged && prev.exportedAt && {exportedAt:prev.exportedAt}),
              ...(prev?.provider ? { provider: prev.provider } : {}),
              ...(prev?.model ? { model: prev.model } : {}),
            },
          },
        };
        await this.putStored(next);
        return this.buildView(writer, article, next);
      }

      if (method === 'v3/distribution/markExported') {
        const req = v3DistributionCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const current = await this.getStored(req.account_id, req.articleId);
        if (!current || current.revision !== req.revision) throw conflict();
        const target = current.drafts[req.platform];
        if (!target) throw new WewriteServiceError('distribution-empty', '请先生成或保存该平台改稿后再标记导出');
        const ts = this.nowIso();
        const next: V3DistributionRecord = {
          ...current,
          revision: current.revision + 1,
          updatedAt: ts,
          drafts: {
            ...current.drafts,
            [req.platform]: { ...target, exportedAt: ts },
          },
        };
        await this.putStored(next);
        return this.buildView(writer, article, next);
      }

      // v3/distribution/clear
      const req = v3DistributionCommands['v3/distribution/clear'].parse(raw);
      this.access.active(req.account_id);
      await this.checkAccess(req.account_id, req.articleId, 'local');
      const writer = await this.access.writer(req.account_id);
      const article = writer.getArticle(req.articleId);
      const current = (await this.getStored(req.account_id, req.articleId)) ?? emptyRecord(req.account_id, req.articleId, this.nowIso());
      if (current.revision !== req.revision) throw conflict();
      const drafts = { ...current.drafts };
      delete drafts[req.platform];
      const next: V3DistributionRecord = {
        ...current,
        revision: current.revision + 1,
        updatedAt: this.nowIso(),
        drafts,
      };
      await this.putStored(next);
      return this.buildView(writer, article, next);
    });
  }

  private async runAdapt(
    req: ReturnType<(typeof v3DistributionCommands)['v3/distribution/adapt']['parse']>,
    signal: AbortSignal,
  ): Promise<V3DistributionView> {
    const prepared = await this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const { provider, model } = writer.settings.llmDefault;
      if (!provider || !model) {
        throw new WewriteServiceError('llm-not-configured', '请先在「模型与设置」中配置默认文本模型，再进行跨平台改写');
      }
      await this.checkAccess(req.account_id, req.articleId, 'generation', provider);
      const article = writer.getArticle(req.articleId);
      const current = (await this.getStored(req.account_id, req.articleId)) ?? emptyRecord(req.account_id, req.articleId, this.nowIso());
      if (current.revision !== req.revision) throw conflict();
      const audience = await this.access.audience(req.account_id);
      return { writer, article, route: { provider, model }, audience };
    });

    const result = await prepared.writer.generateV3PlatformAdaptation(
      {
        platform: req.platform,
        title: prepared.article.title,
        markdown: prepared.article.markdown,
        accountContext: prepared.audience,
        extraInstruction: req.extraInstruction,
      },
      signal,
      prepared.route,
      () =>
        this.access.lock(async () => {
          this.access.active(req.account_id);
          await this.checkAccess(req.account_id, req.articleId, 'generation', prepared.route.provider);
        }),
    );

    return this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const article = writer.getArticle(req.articleId);
      const latest = (await this.getStored(req.account_id, req.articleId)) ?? emptyRecord(req.account_id, req.articleId, this.nowIso());
      if (latest.revision !== req.revision) throw conflict();
      const prev = latest.drafts[req.platform];
      const ts = this.nowIso();
      const next: V3DistributionRecord = {
        ...latest,
        revision: latest.revision + 1,
        updatedAt: ts,
        drafts: {
          ...latest.drafts,
          [req.platform]: {
            platform: req.platform,
            title: result.output.title,
            body: result.output.body,
            tags: result.output.tags,
            coverHook: result.output.coverHook,
            originalLink: req.platform === 'xhs' ? '' : (prev?.originalLink ?? ''),
            sourceVersion: distributionSourceVersion(article),
            updatedAt: ts,
            provider: result.provider,
            model: result.model,
          },
        },
      };
      await this.putStored(next);
      return this.buildView(writer, article, next);
    });
  }

  async close() {
    await (await this.domain)?.close();
  }
}
