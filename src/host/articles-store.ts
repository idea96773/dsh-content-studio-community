/** 文章 CRUD、预览与管线产物落库。写操作经注入的 serialize 串行化。单文件 <=300 行。 */

import { articleLayout, matchingLayout, writableLayout, type AppliedLayout } from '../shared/article-layout';
import { sourceVersion } from './delivery-content';
import { defaultForNewManuscript } from '../shared/layout-theme';
import { directImportIssue } from '../shared/manuscript-import';
import { libraryArticleId, libraryArticleSource } from '../shared/library-article';
import { randomUUID } from 'node:crypto';
import type { ArticleDetail, ArticleListItem, RunParams } from '../shared/contract';
import { convertArticle } from '../render/convert';
import { ArticleRecordSchema, isDeletedArticle, type ArticleRecord, type SettingsRecord } from './domain';
import type { DomainTables } from './store';
import type { RunStore } from './pipeline/engine';
import { articleToDetail, articleToListItem } from './views';
import { WewriteServiceError } from './service-errors';
import {
  articleHistory, articleVersionsForWrite, checkArticleTimestamp, manuscriptFields, nextArticleTimestamp,
  recordRevision, revisionRuns, sameManuscript, sealedArticle,
} from './manuscript-versions';

export interface ArticleStoreDeps {
  readonly tables: DomainTables;
  readonly runStore: RunStore;
  readonly serialize: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly nowIso: () => string;
  readonly accountId?: string;
  readonly getSettings: () => SettingsRecord;
}

export interface ArticleSaveInput {
  id?: string; creationKey?: string; expectedUpdatedAt?: string; editSession?: string;
  slug: string; title: string; digest: string; markdown: string; theme: string;
}

interface RunResultGrant {
  readonly accountId: string | null;
  readonly runId: string;
  readonly articleId: string;
  readonly create: boolean;
  readonly expiresAt: number;
}

export class ArticleStore {
  private readonly runGrants = new WeakSet<RunResultGrant>();
  constructor(private readonly deps: ArticleStoreDeps) {}

  reserveRunResult(runId: string, articleId?: string) {
    if (this.deps.runStore.get(runId)) throw Error('该任务已发起');
    const grant = Object.freeze({
      accountId: this.deps.accountId ?? null, runId,
      articleId: articleId ?? 'art_' + randomUUID().replaceAll('-', '').slice(0, 12),
      create: articleId === undefined, expiresAt: Date.parse(this.deps.nowIso()) + 60 * 60 * 1000,
    });
    this.runGrants.add(grant);
    return grant;
  }

  releaseRunResult(grant: RunResultGrant) { this.runGrants.delete(grant); }

  list(): ArticleListItem[] {
    return [...this.deps.tables.articles.entries()]
      .map(([, record]) => record)
      .filter(record => !isDeletedArticle(record))
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .map(articleToListItem);
  }

  isDeleted(id: string) {
    return isDeletedArticle(this.deps.tables.articles.get(id));
  }

  private read(id: string, includeDeleted = false) {
    const record = this.deps.tables.articles.get(id);
    if (!record || (!includeDeleted && isDeletedArticle(record))) throw new WewriteServiceError('article-not-found', `文章不存在：${id}`);
    return record;
  }

  get(id: string): ArticleDetail {
    return articleToDetail(this.read(id));
  }

  currentVersion(id:string) {
    return articleVersionsForWrite(this.read(id)).at(-1)!.number;
  }

  revisionRuns(id: string): (string | undefined)[] {
    return [...new Set(articleVersionsForWrite(this.read(id)).flatMap(revisionRuns))];
  }

  currentRevisionRuns(id: string): (string | undefined)[] {
    // Source checks also need the provenance of a manuscript awaiting explicit recovery.
    const versions = articleVersionsForWrite(this.read(id, true));
    return revisionRuns(versions[versions.length - 1]);
  }

  history(id: string, allowedRunIds?: ReadonlySet<string | undefined>) {
    return articleHistory(this.read(id), allowedRunIds);
  }

  async restore(id: string, number: number, expectedUpdatedAt: string, allowedRunIds?: ReadonlySet<string | undefined>): Promise<ArticleDetail> {
    return this.deps.serialize(async () => {
      const article = this.read(id);
      checkArticleTimestamp(article, expectedUpdatedAt);
      const history = articleHistory(article, allowedRunIds);
      const target = history.versions.find(version => version.number === number);
      if (!target || number === history.current || !history.versions.some(v => v.number === history.current)) {
        throw new WewriteServiceError('article-version-unavailable', '请选择可以读取的历史版本后再恢复。');
      }
      const layout = article.layout && article.theme !== target.theme
        ? {...article.layout,theme:target.theme,revision:article.layout.revision+1,updatedAt:nextArticleTimestamp(this.deps.nowIso(), article.updatedAt)}
        : article.layout;
      const next = recordRevision({
        ...article, ...manuscriptFields(target), layout, contentAt:undefined, status: 'editing',
        updatedAt: nextArticleTimestamp(this.deps.nowIso(), article.updatedAt),
      }, article, 'restore', undefined, target.number);
      await this.deps.tables.articles.put(id, next);
      return articleToDetail(next);
    });
  }

  async applyLayout(id: string, version: string, revision: number, options: Pick<AppliedLayout,'theme'|'fontSize'|'lineHeight'>) {
    return this.deps.serialize(async () => {
      const article = this.read(id), current = articleLayout(article);
      if (sourceVersion(article) !== version || current.revision !== revision) throw new WewriteServiceError('layout-version-conflict','母稿或排版版本已更新，请重新读取');
      writableLayout.parse(options);
      if (revision && matchingLayout(current, options)) return current;
      const updatedAt = nextArticleTimestamp(this.deps.nowIso(), article.updatedAt);
      const layout = {...options,revision:revision+1,updatedAt};
      await this.deps.tables.articles.put(id,{...article,theme:layout.theme,layout,updatedAt,
        contentAt:article.contentAt ?? article.updatedAt,manuscriptVersions:articleVersionsForWrite(article)});
      return layout;
    });
  }

  async seal(id: string, expectedUpdatedAt: string, signedVersion?: string): Promise<void> {
    return this.deps.serialize(async () => {
      const article = this.read(id);
      checkArticleTimestamp(article, expectedUpdatedAt);
      const next = sealedArticle(article,signedVersion);
      if (article !== next) await this.deps.tables.articles.put(id, next);
    });
  }

  // Copies are allocated in sequence. Tombstones occupy their original slots permanently.
  private libraryCopy(sourceId: string, version: number) {
    for (let copy = 1; ; copy++) {
      const id = libraryArticleId(sourceId, version, copy);
      const record = this.deps.tables.articles.get(id);
      if (!record || !isDeletedArticle(record)) return { id, record };
    }
  }

  openLibraryArticle(sourceId: string, version: number, title: string, markdown: string) {
    return this.deps.serialize(async () => {
      const { id, record } = this.libraryCopy(sourceId, version);
      if (record) return articleToDetail(record);
      return this.writeManuscript({ slug: id.replaceAll('_', '-'), title, markdown, digest: '', theme: 'default' }, id);
    });
  }

  async save(input: ArticleSaveInput, strictExisting=false): Promise<ArticleDetail> {
    return this.deps.serialize(async () => {
      const importedId = input.creationKey ? 'art_import_' + input.creationKey : undefined;
      if (importedId && input.id) throw Error('新建与编辑标识不能同时使用');
      const priorImport = importedId ? this.deps.tables.articles.get(importedId) : undefined;
      if (priorImport) return this.get(priorImport.id);
      if (!input.id) {
        const issue = directImportIssue(input.markdown);
        if (issue) throw Error(issue);
      }
      const existing = input.id ? this.deps.tables.articles.get(input.id) : undefined;
      if (isDeletedArticle(existing)) throw new WewriteServiceError('article-not-found','这篇稿件已删除');
      if(strictExisting && input.id && !existing)throw new WewriteServiceError('article-not-found','当前账号中没有这篇稿件');
      checkArticleTimestamp(existing, input.expectedUpdatedAt);
      if (existing?.layout?.revision && existing.theme!==input.theme && !input.expectedUpdatedAt)
        throw new WewriteServiceError('article-version-conflict','修改已应用主题前，请重新读取本篇版本。');
      // A review and its platform drafts are bound to a version that includes updatedAt.
      if (existing && existing.slug === input.slug && sameManuscript(existing, input)) {
        return articleToDetail(existing);
      }
      return this.writeManuscript(input, existing?.id ?? importedId ?? `art_${randomUUID().replaceAll('-', '').slice(0, 12)}`, existing);
    });
  }

  // The host reserves this ID in the V3 source ledger before model IO. Never adopt a client-provided article ID.
  createFromV3(sessionId: string, title: string, markdown: string) {
    return this.deps.serialize(async () => {
      const id = 'art_v3_' + sessionId;
      if (this.deps.tables.articles.get(id)) throw Error('该创作会话已生成过稿件');
      return this.writeManuscript({slug:'v3-'+sessionId,title,markdown,digest:'',theme:'default'},id,undefined,'generated');
    });
  }

  private async writeManuscript(input: ArticleSaveInput, id: string, existing?: ArticleRecord, initialKind: 'import'|'generated'='import', bodyIds?: readonly string[]) {
    const now = nextArticleTimestamp(this.deps.nowIso(), existing?.updatedAt);
    const currentLayout = existing && articleLayout(existing);
    const themeChanged = currentLayout && currentLayout.theme !== input.theme;
    const layout = themeChanged ? {...currentLayout,theme:input.theme,revision:currentLayout.revision+1,updatedAt:now} : existing?.layout;
    const layoutOnly = existing && themeChanged && sameManuscript({...existing,theme:input.theme},input);
    const record = ArticleRecordSchema.parse({
      ...existing, layout, contentAt:layoutOnly ? existing.contentAt ?? existing.updatedAt : undefined,
      v: 1,
      id,
      slug: input.slug,
      title: input.title,
      digest: input.digest,
      status: existing?.status ?? 'editing',
      markdown: input.markdown,
      theme: !existing && input.theme === 'default' ? defaultForNewManuscript(this.deps.getSettings().defaultTheme) : input.theme,
      bodyImageIds: bodyIds ?? existing?.bodyImageIds ?? [],
      ...(existing?.coverImageId ? { coverImageId: existing.coverImageId } : {}),
      ...(existing?.wechatMediaId ? { wechatMediaId: existing.wechatMediaId } : {}),
      ...(existing?.thumbMediaId ? { thumbMediaId: existing.thumbMediaId } : {}),
      ...(existing?.lastRunId ? { lastRunId: existing.lastRunId } : {}),
      selectionRewrites: existing?.selectionRewrites,
      deletions: existing?.deletions,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    const next = layoutOnly ? {...record,manuscriptVersions:articleVersionsForWrite(existing)} : recordRevision(record, existing, existing ? 'edit' : initialKind, input.editSession);
    await this.deps.tables.articles.put(record.id, next);
    return articleToDetail(next);
  }

  async delete(id: string, expectedUpdatedAt?: string, authorize?: () => Promise<void>) {
    return this.deps.serialize(async () => {
      const article = this.deps.tables.articles.get(id);
      if (!article) return { deleted: false };
      await authorize?.();
      if (isDeletedArticle(article)) return { deleted: false, deletedAt: article.deletions!.at(-1)!.deletedAt };
      if (article.deletions?.length && !expectedUpdatedAt)
        throw new WewriteServiceError('article-version-conflict', '稿件已恢复，请重新打开并核对当前版本再删除。');
      checkArticleTimestamp(article, expectedUpdatedAt);
      const deletedAt = nextArticleTimestamp(this.deps.nowIso(), article.updatedAt);
      const deletions = [...(article.deletions ?? []), { accountId: this.deps.accountId ?? null, deletedAt }];
      await this.deps.tables.articles.put(id, { ...article, deletions });
      return { deleted: true, deletedAt };
    });
  }

  async recover(id: string, deletedAt: string, authorize?: () => Promise<void>) {
    return this.deps.serialize(async () => {
      const article = this.read(id, true);
      await authorize?.();
      const last = article.deletions?.at(-1);
      if (!last || last.accountId !== (this.deps.accountId ?? null) || last.deletedAt !== deletedAt) {
        throw Error('删除记录已变化，请核对本次删除时间。');
      }
      if (last.recoveredAt) return articleToDetail(article);
      const source = libraryArticleSource(id);
      if (source && this.libraryCopy(source.id, source.version).record) {
        throw Error('此资料版本已有在用稿件。请先删除当前副本，再恢复原稿。');
      }
      const recoveredAt = nextArticleTimestamp(this.deps.nowIso(), deletedAt);
      const next = { ...article, updatedAt: recoveredAt, manuscriptVersions: articleVersionsForWrite(article),
        deletions: [...article.deletions!.slice(0, -1), { ...last, recoveredAt }] };
      await this.deps.tables.articles.put(id, next);
      return articleToDetail(next);
    });
  }

  preview(input: { id: string } | { markdown: string; theme: string; title?: string; digest?: string }): { html: string } {
    if ('id' in input) {
      const article = this.get(input.id);
      return { html: convertArticle(article) };
    }
    return { html: convertArticle(input) };
  }

  /** 管线渲染完成后落库：绑定 articleId 则更新，否则按成稿新建（slug/标题/摘要推导）。返回文章 id。 */
  async persistProduced(markdown: string, runId: string, expectedUpdatedAt?: string, grant?: RunResultGrant, signal?: AbortSignal): Promise<string> {
    return this.deps.serialize(async () => {
      signal?.throwIfAborted();
      const run = this.deps.runStore.get(runId);
      if (this.deps.accountId || grant) {
        if (!grant || !this.runGrants.has(grant) || grant.accountId !== (this.deps.accountId ?? null) ||
            grant.runId !== runId || grant.expiresAt <= Date.parse(this.deps.nowIso()) || run?.status !== 'running' ||
            (grant.create ? run.articleId !== undefined || this.deps.tables.articles.get(grant.articleId) : run.articleId !== grant.articleId)) {
          throw new WewriteServiceError('run-result-unauthorized', '本次任务的成稿保存凭据无效或已过期。');
        }
      }
      const existing = run?.articleId ? this.deps.tables.articles.get(run.articleId) : undefined;
      if (run?.articleId && (!existing || isDeletedArticle(existing))) {
        if (expectedUpdatedAt) throw new WewriteServiceError('article-version-conflict', '目标母稿已删除，无法保存本次生成结果。');
        throw new WewriteServiceError('article-not-found', '目标母稿不存在。');
      }
      checkArticleTimestamp(existing, expectedUpdatedAt);
      const now = nextArticleTimestamp(this.deps.nowIso(), existing?.updatedAt);
      const record = ArticleRecordSchema.parse({
        ...existing, contentAt:undefined,
        v: 1,
        id: existing?.id ?? grant?.articleId ?? `art_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        slug: existing?.slug ?? `run-${runId.slice(4, 16)}`,
        // v0.5 标题硬绑：启动 brief 给定标题优先于成稿推导（给了就是最终标题）。
        title: existing?.title ?? run?.paramsSnapshot.brief?.title ?? deriveTitle(markdown),
        digest: existing?.digest ?? deriveDigest(markdown),
        status: 'rendered',
        markdown,
        theme: existing?.theme ?? run?.paramsSnapshot.theme ?? defaultForNewManuscript(this.deps.getSettings().defaultTheme),
        bodyImageIds: existing?.bodyImageIds ?? [],
        ...(existing?.coverImageId ? { coverImageId: existing.coverImageId } : {}),
        ...(existing?.wechatMediaId ? { wechatMediaId: existing.wechatMediaId } : {}),
        ...(existing?.thumbMediaId ? { thumbMediaId: existing.thumbMediaId } : {}),
        lastRunId: runId,
        selectionRewrites: existing?.selectionRewrites,
        deletions: existing?.deletions,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      if (existing?.lastRunId !== runId || !sameManuscript(existing, record)) {
        await this.deps.tables.articles.put(record.id, recordRevision(record, existing, 'generated'));
      }
      if (grant) this.releaseRunResult(grant);
      return record.id;
    });
  }

  /** images 步产物回绑（P0-1）：封面/正文图 id 写回文章记录——推送核心流的绑定链。 */
  async bindImages(
    articleId: string,
    bound: { readonly coverImageId?: string; readonly bodyImageIds: readonly string[] },
  ): Promise<void> {
    await this.deps.serialize(async () => {
      const record = this.deps.tables.articles.get(articleId);
      if (!record || isDeletedArticle(record)) return;
      const merged = ArticleRecordSchema.parse({
        ...record, contentAt:undefined,
        manuscriptVersions: articleVersionsForWrite(record),
        coverImageId: bound.coverImageId ?? record.coverImageId,
        bodyImageIds: bound.bodyImageIds.length ? [...bound.bodyImageIds] : record.bodyImageIds,
        updatedAt: nextArticleTimestamp(this.deps.nowIso(), record.updatedAt),
      });
      await this.deps.tables.articles.put(articleId, merged);
    });
  }

  /** V3.2 智能配图与双封面：按显式字段更新封面或正文图列表（允许清空正文图）。 */
  async replaceImages(
    articleId: string,
    patch: { readonly coverImageId?: string; readonly bodyImageIds?: readonly string[]; markdown?: string; expectedUpdatedAt?: string },
  ): Promise<ArticleDetail> {
    return this.deps.serialize(async () => {
      const record = this.deps.tables.articles.get(articleId);
      if (!record || isDeletedArticle(record)) {
        throw new WewriteServiceError('article-not-found', `文章不存在：${articleId}`);
      }
      checkArticleTimestamp(record, patch.expectedUpdatedAt);
      if (patch.markdown !== undefined && patch.markdown !== record.markdown) {
        return this.writeManuscript({ ...record, markdown: patch.markdown }, articleId, record, 'import', patch.bodyImageIds);
      }
      const merged = ArticleRecordSchema.parse({
        ...record, contentAt: undefined,
        manuscriptVersions: articleVersionsForWrite(record),
        coverImageId: patch.coverImageId !== undefined ? patch.coverImageId : record.coverImageId,
        bodyImageIds: patch.bodyImageIds !== undefined ? [...patch.bodyImageIds] : record.bodyImageIds,
        updatedAt: nextArticleTimestamp(this.deps.nowIso(), record.updatedAt),
      });
      await this.deps.tables.articles.put(articleId, merged);
      return articleToDetail(merged);
    });
  }
}

function deriveTitle(markdown: string): string {
  const heading = markdown.trim().match(/^#{0,2}\s*(.+)$/m);
  return (heading?.[1] ?? '未命名稿件').slice(0, 40);
}

function deriveDigest(markdown: string): string {
  return markdown.replace(/[#>*`\-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 110);
}

export type { RunParams };
