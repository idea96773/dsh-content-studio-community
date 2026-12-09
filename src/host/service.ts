/** WeWriteService（架构 §3）：host 级唯一服务；写操作串行化。重活已拆 images/wechat-flow/articles-store/schedules-store/views。 */

import { assertBusinessData } from './credential-write-guard';
import { ownedCredentials, imageTarget, wechatTarget } from './credential-registry';
import { sectorCredentialRef } from './sector-credential';
import { CONTRACT_VERSION, DEFAULT_IMAGE_COUNT, type ArticleDetail, type ArticleListItem, type ConfigView, type HotspotDigestItem, type HotspotItem, type HotspotItemDigest, type RunDetail, type RunParams, type PushDraftResult, type PushEvent, type RunSummary, type ScheduleViewModel, type SnapshotResponse } from '../shared/contract';
import { CREDENTIAL_REFS, STUDIO_IMAGE_PROVIDERS, isStudioImageProvider } from '../shared/image-provider-ids';
import { convertArticle } from '../render/convert';
import { decodeDocument } from './library-decoder';
import { createHash, randomUUID } from 'node:crypto';
import { defaultForNewManuscript } from '../shared/layout-theme';
import { SettingsRecordSchema, type ImageRecord, type SettingsRecord, type RunRecord } from './domain';
import { rewriteSystemPrompt, rewriteUserPrompt, streamLlmText, type PipelineLlm } from './pipeline/llm';
import { digestHotspotItem as runHotspotDigest } from './hotspot-digest';
import { createPipelineEngine, pruneTerminalRuns, type PipelineEngine, type RunStore } from './pipeline/engine';
import { aggregateHotspots, buildHotspotSources } from './pipeline/steps/topic';
import { qualityGatesRunner } from './pipeline/steps/gates';
import { resolveLogger, unwrapCredential, type CredentialsService, type DeepSeekAccountService, type HostLogger, type LlmService, type StorageDomainHandle } from './platform';
import { createAgentToolsGate, type AgentToolsGate } from './agent-tools-gate';
import { createCallRunBindings, type CallRunBindings } from './call-run-bindings';
import { createSchedulerService } from './scheduler/service';
import { createDomainRunStore, openTables, parseGlobalState, type DomainTables, type GlobalState } from './store';
import { createImagesGenerator, type SingleImageRequest } from './images';
import type { ModelObserver } from '../shared/model-usage';
import { ModelActivity } from './model-activity';
import { generateLaunchPlan } from './launch-plans';
import { generateTitleBatch } from './title-generator';
import { generateV3Body, generateV3CoverPlan, generateV3ImagePlan, generateV3PlatformAdaptation, generateV3Titles, type V3AdaptInput, type V3BodyInput, type V3CoverPlanInput, type V3ImagePlanInput, type V3ModelRoute, type V3TitleInput } from './v3-methods';
import type { TitleInput, TitleMode, TitlePromptConfig } from '../shared/title-lab';
import type { AccountProfile } from '../shared/accounts';
import type { GenerateLaunchInput } from '../shared/launch-plan';
import type { StoredStrategy } from '../shared/strategy';
import { bindUploadedCover, generateCover, readCoverPreview, type CoverDeps } from './cover';
import { listPushEvents as listPushEventViews, type PushEventDeps } from './push-events';
import { ArticleStore, type ArticleSaveInput } from './articles-store';
import { SelectionRewrites } from './selection-rewrites';
import { ScheduleStore } from './schedules-store';
import { diagnoseWeChat, pushArticleDraft, type WeChatFlowDeps } from './wechat-flow';
import { sourceVersion } from './delivery-content';
import { articleLayout } from '../shared/article-layout';
import type { DraftAttempt } from '../shared/wechat-draft';
import { redactLogText, truncateMessage } from './redaction';
import { buildConfigView, runToDetail, runToSummary, scheduleToView } from './views';
import { toServiceError, WewriteServiceError } from './service-errors';
import type { DiagnoseResult } from './wechat/client';

export { WewriteServiceError };

type ImageAspect = import('../shared/image-aspect').ImageAspect;
export interface ServiceDeps {
  readonly imagePreferences?: import('./platform').KvTable<unknown>;
  readonly domain: StorageDomainHandle;
  readonly accountId?: string;
  readonly assertRunAccountActive?: () => void;
  readonly withActiveRunAccount?: <T>(action: () => Promise<T>) => Promise<T>;
  readonly observeUsage?: ModelObserver;
  readonly modelActivity?: {text: ModelActivity; images: ModelActivity};
  readonly layoutTheme?: () => string;
  readonly sharedModels?: () => Pick<SettingsRecord, 'llmDefault' | 'imageProviders' | 'defaultImageSize'>;
  readonly credentials: CredentialsService;
  readonly llm: LlmService;
  readonly deepseekAccount?: DeepSeekAccountService;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly logger?: HostLogger;
  /** 热榜逐条速览 LLM 调用超时毫秒（默认 45s；测试注入缩短值验证 abort 分支）。 */
  readonly digestTimeoutMs?: number;
  /** AI 改写 LLM 调用超时毫秒（默认 45s；测试注入缩短值验证 abort 分支）。 */
  readonly rewriteTimeoutMs?: number;
  readonly agentToolsConfigDefault?: boolean; // AC-M1-12 插件 config 默认（patch 值；未显式设置时闸门回落它）
}

/** 热榜逐条速览与 AI 改写的单次 LLM 调用上限（uiux v0.3 拍板各 45s）。 */
const HOTSPOT_DIGEST_TIMEOUT_MS = 45_000;
const REWRITE_TIMEOUT_MS = 45_000;

export class WeWriteService {
  private readonly tables: DomainTables;
  private readonly runStore: RunStore;
  private readonly engine: PipelineEngine;
  private readonly logger: HostLogger;
  private readonly nowFn: () => Date;
  private state: GlobalState;
  private operationTail: Promise<unknown> = Promise.resolve();
  private readonly articles: ArticleStore;
  readonly selectionRewrites: SelectionRewrites;
  private readonly schedules: ScheduleStore;
  private readonly scheduler: ReturnType<typeof createSchedulerService>;
  /** callId→runId 内存映射（M2 运行卡 callId 兜底链；有界 FIFO，dispose 清空）+ AC-M1-12 单一真源闸门。 */
  private readonly callBindings: CallRunBindings;
  private readonly agentToolsGate: AgentToolsGate;
  readonly modelActivity: {text: ModelActivity; images: ModelActivity};
  private readonly observedLlm: PipelineLlm;
  generateV3Titles(input: V3TitleInput, signal: AbortSignal, route: V3ModelRoute, beforeSend?: () => Promise<void> | void) {
    return generateV3Titles(this.observedLlm, route, input, signal, {
      beforeSend, resolveModelInfo: this.deps.llm.resolveModelInfo?.bind(this.deps.llm),
    });
  }
  generateV3Body(input: V3BodyInput, signal: AbortSignal, route: V3ModelRoute, beforeSend?: () => Promise<void> | void) {
    return generateV3Body(this.observedLlm, route, input, signal, {
      beforeSend, resolveModelInfo: this.deps.llm.resolveModelInfo?.bind(this.deps.llm),
    });
  }
  generateV3ImagePlan(input: V3ImagePlanInput, signal: AbortSignal, route: V3ModelRoute, beforeSend?: () => Promise<void> | void) {
    return generateV3ImagePlan(this.observedLlm, route, input, signal, {
      beforeSend, resolveModelInfo: this.deps.llm.resolveModelInfo?.bind(this.deps.llm),
    });
  }
  generateV3CoverPlan(input: V3CoverPlanInput, signal: AbortSignal, route: V3ModelRoute, beforeSend?: () => Promise<void> | void) {
    return generateV3CoverPlan(this.observedLlm, route, input, signal, {
      beforeSend, resolveModelInfo: this.deps.llm.resolveModelInfo?.bind(this.deps.llm),
    });
  }
  generateV3PlatformAdaptation(input: V3AdaptInput, signal: AbortSignal, route: V3ModelRoute, beforeSend?: () => Promise<void> | void) {
    return generateV3PlatformAdaptation(this.observedLlm, route, input, signal, {
      beforeSend, resolveModelInfo: this.deps.llm.resolveModelInfo?.bind(this.deps.llm),
    });
  }
  generateTitles(
    request: {account_id: string; mode: TitleMode; input: TitleInput},
    strategy: StoredStrategy | null,
    account: Pick<AccountProfile, 'name' | 'track'>,
    signal: AbortSignal,
    promptConfig?: TitlePromptConfig | null,
  ) {
    return generateTitleBatch(
      this.observedLlm,
      this.settings.llmDefault,
      request,
      strategy,
      signal,
      promptConfig ? { account, promptConfig } : { account },
    );
  }

  // Hold the same queue used by draft edits until the dependent title decision is persisted.
  withTitleSource<T>(id: string, action: (article: ArticleDetail | null) => Promise<T>): Promise<T> {
    return this.serialize(() => {
      let article: ArticleDetail | null = null;
      try { article = this.getArticle(id); }
      catch (error) {
        if (!(error instanceof WewriteServiceError && error.code === 'article-not-found')) throw error;
      }
      return action(article);
    });
  }
  generatePlan(input: GenerateLaunchInput, strategy: StoredStrategy, signal: AbortSignal) {
    return generateLaunchPlan(this.observedLlm, this.settings.llmDefault, input, strategy, signal);
  }
  private readonly imagesGenerator: ReturnType<typeof createImagesGenerator>;

  private constructor(private readonly deps: ServiceDeps) {
    this.modelActivity = deps.modelActivity ?? {text: new ModelActivity(), images: new ModelActivity()};
    this.tables = openTables(deps.domain);
    this.logger = resolveLogger({ logger: deps.logger }, 'dsh-wewrite');
    this.nowFn = deps.now ?? (() => new Date());
    this.state = parseGlobalState(deps.domain.global.get(), this.logger);
    this.callBindings = createCallRunBindings();
    this.agentToolsGate = createAgentToolsGate({ touched: () => this.state.agentToolsTouched, explicit: () => this.state.settings.agentToolsEnabled, configDefault: deps.agentToolsConfigDefault ?? false });
    this.runStore = createDomainRunStore(this.tables.runs, this.logger);
    this.selectionRewrites = new SelectionRewrites(this.tables.articles, deps.accountId ?? null,
      operation => this.serialize(operation), () => this.nowIso());
    this.articles = new ArticleStore({
      tables: this.tables,
      runStore: this.runStore,
      accountId: deps.accountId,
      serialize: <T,>(operation: () => Promise<T>) => this.serialize(operation),
      nowIso: () => this.nowIso(),
      getSettings: () => this.settings,
    });
    this.schedules = new ScheduleStore({
      tables: this.tables,
      serialize: <T,>(operation: () => Promise<T>) => this.serialize(operation),
      nowIso: () => this.nowIso(),
      startRun: (schedule) => this.startRun({ trigger: 'schedule', params: schedule.params, scheduleId: schedule.id }),
    });
    const llm = deps.llm as unknown as PipelineLlm;
    this.observedLlm = {
      stream: options => llm.stream(options),
      observe: (provider, model) => {
        const activity = this.modelActivity.text.begin(JSON.stringify([provider, model]));
        const usage = deps.observeUsage?.('text', provider, model);
        return state => { activity(state); usage?.(state); };
      },
    };
    this.imagesGenerator = createImagesGenerator({
      getImageAspect: provider => this.imageAspect(provider),
      observe: provider => this.modelActivity.images.begin(provider),
      observeUsage: deps.observeUsage,
      getSettings: () => this.settings,
      resolveCredential: (ref, target) => Promise.resolve(deps.credentials.resolve(ref, target)).then(unwrapCredential),
      now: this.nowFn,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      persist: records => this.withActiveRunAccount(() => this.serialize(async () => {
        for (const record of records) {
          if (this.isArticleDeleted(record.articleId)) throw new WewriteServiceError('article-not-found', '稿件已删除');
          await this.tables.images.put(record.id, record);
        }
      })),
    });
    this.engine = createPipelineEngine({
      llm: this.observedLlm,
      store: this.runStore,
      gates: qualityGatesRunner,
      renderer: { convert: ({ markdown, theme }) => convertArticle({ markdown, theme }) },
      topicSource: { fetch: async (limit: number) => [...(await this.fetchHotspots(limit))] },
      images: this.imagesGenerator,
      onImagesBound: ({ articleId, coverImageId, bodyImageIds }) =>
        this.withActiveRunAccount(() => this.articles.bindImages(articleId, { coverImageId, bodyImageIds })),
      now: this.nowFn,
    });
    this.scheduler = createSchedulerService({
      loadSchedules: async () => [...this.tables.schedules.entries()].map(([, record]) => record),
      saveSchedule: async (record) => this.tables.schedules.put(record.id, record),
      claim: (key) => this.claimOccurrence(key),
      startRun: async (schedule) => this.startRun({ trigger: 'schedule', params: schedule.params, scheduleId: schedule.id }).runId,
      now: this.nowFn,
    });
  }

  static async open(deps: ServiceDeps): Promise<WeWriteService> {
    const service = new WeWriteService(deps);
    await service.persistState();
    const recovered = await service.engine.resumeInterrupted();
    if (recovered > 0) service.logger.warn(`宿主停机打断 ${recovered} 个 run，已标记 interrupted（不自动补偿重跑）`);
    return service;
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationTail.then(operation, operation);
    this.operationTail = next.catch(() => undefined);
    return next;
  }

  private async persistState(): Promise<void> {
    await this.deps.domain.global.set(this.state);
  }

  imageAspect(provider: string): ImageAspect | undefined {
    return this.deps.imagePreferences?.get(provider) as ImageAspect | undefined;
  }

  async setImageAspect(provider: 'openai' | 'youchuang', ratio: ImageAspect) {
    if (!this.deps.imagePreferences) throw Error('生图比例存储尚未就绪，请重启宿主。');
    await this.deps.imagePreferences.put(provider, ratio);
  }

  get settings() {
    const settings = { ...this.state.settings, ...this.deps.sharedModels?.() };
    return { ...settings, imageProviders: settings.imageProviders.filter(entry => isStudioImageProvider(entry.providerId)),
      ...(this.deps.layoutTheme ? {defaultTheme:this.deps.layoutTheme()} : {}) };
  }

  private nowIso(): string {
    return this.nowFn().toISOString();
  }

  // ── snapshot / hotspots / runs ─────────────────────────────────────────────

  async snapshot(): Promise<SnapshotResponse> {
    const stored = await this.getConfig();
    const config = { ...stored, settings:{ ...stored.settings, defaultTheme:defaultForNewManuscript(stored.settings.defaultTheme) } };
    const { provider, model } = config.settings.llmDefault;
    const text = this.modelActivity.text.read(JSON.stringify([provider, model]));
    const images = Object.fromEntries(STUDIO_IMAGE_PROVIDERS.flatMap(id => {
      const result = this.modelActivity.images.read(id);
      return result ? [[id, result] as const] : [];
    }));
    return {
      ...(text || Object.keys(images).length ? { modelActivity: { ...(text ? { text } : {}), images } } : {}),
      articles: this.listArticles(),
      runs: this.listRuns(),
      schedules: [...this.tables.schedules.entries()].map(([, record]) => scheduleToView(record)),
      config,
      serverNow: this.nowIso(),
      capabilities: { contractVersion: CONTRACT_VERSION, features: ['scheduler', 'images', 'hotspots', 'gates'] },
    };
  }

  listRuns(): RunSummary[] {
    return this.runStore
      .all()
      .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))
      .map(runToSummary);
  }

  async fetchHotspots(limit = 20): Promise<HotspotItem[]> {
    const sources = buildHotspotSources({ aggregatorUrl: this.settings.hotspotAggregatorUrl, fetchImpl: this.deps.fetchImpl });
    const { items, failures } = await aggregateHotspots(sources, limit);
    for (const failure of failures) {
      this.logger.warn(truncateMessage(redactLogText(`热榜源 ${failure.sourceId} 拉取失败：${failure.message}`)));
    }
    return [...items];
  }

  /** 热榜逐条 AI 速览（uiux v0.3 §1）：抓原文→抽取→LLM；抓取失败静默降级 title 模式。 */
  async digestHotspotItem(item: HotspotDigestItem): Promise<HotspotItemDigest> {
    return runHotspotDigest(
      {
        llm: this.observedLlm,
        provider: this.settings.llmDefault.provider,
        model: this.settings.llmDefault.model,
        ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
        logger: this.logger,
        timeoutMs: this.deps.digestTimeoutMs ?? HOTSPOT_DIGEST_TIMEOUT_MS,
        nowIso: () => this.nowIso(),
      },
      item,
    );
  }

  /** AI 改写选中段（uiux v0.3 §3）：只输出改写文本，maxTokens 随原文长度缩放。 */
  async rewriteText(input: { text: string; instruction: string; title?: string; contextBefore?: string; contextAfter?: string }, signal?: AbortSignal): Promise<{ text: string }> {
    signal?.throwIfAborted();
    const startedAt = Date.now();
    const { provider, model } = this.settings.llmDefault;
    if (!provider || !model) {
      throw new WewriteServiceError('llm-not-configured', '尚未配置默认模型：请先到「设置」里选择 AI 供应商与模型，再改写选中段落');
    }
    const timeoutMs = this.deps.rewriteTimeoutMs ?? REWRITE_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const outcome = await streamLlmText(
        this.observedLlm,
        {
          purpose: 'wewrite-article-rewrite',
          requireComplete: true,
          system: rewriteSystemPrompt(),
          user: rewriteUserPrompt(input),
          provider,
          model,
          maxTokens: Math.min(4000, input.text.length * 3 + 500),
        },
        signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      );
      signal?.throwIfAborted();
      if (outcome.status === 'aborted') {
        throw new WewriteServiceError('rewrite-timeout', `AI 改写超时（${Math.round(timeoutMs / 1000)} 秒），已取消，请重试`);
      }
      // rewrite-error 分流：LLM 供应商错误的 code/message 原样透传
      if (outcome.status === 'error') throw new WewriteServiceError(outcome.code, outcome.message);
      if (!outcome.text) throw new WewriteServiceError('rewrite-empty', '模型未返回任何改写内容，请重试');
      this.logger.info(
        `article rewrite ok：model=${model} ${Date.now() - startedAt}ms in=${input.text.length} out=${outcome.text.length}`,
      );
      return { text: outcome.text };
    } catch (error) {
      const code = error instanceof WewriteServiceError ? error.code : 'unknown';
      this.logger.warn(`article rewrite failed（${code}）：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private withActiveRunAccount<T>(action: () => Promise<T>) {
    return this.deps.withActiveRunAccount ? this.deps.withActiveRunAccount(action) : action();
  }

  startRun(input: { trigger: 'manual' | 'schedule'; params: RunParams; articleId?: string; scheduleId?: string; runId?: string; beforeModelCall?: () => Promise<void>; beforeImages?: () => Promise<void>; withResultAccess?: (write: () => Promise<string>) => Promise<string> }): { runId: string } {
    this.deps.assertRunAccountActive?.();
    // settings.llmDefault 解析进 params.llm（本次显式覆盖优先）——paramsSnapshot 记录实际用的供应商/模型。
    // v0.5.6：不传 imageCount 时缺省产封面（DEFAULT_IMAGE_COUNT=1）——缺封面就永远推不了草稿箱。
    // 显式传 0 仍然尊重（无图成稿），只是不再是「什么都不填」的默认结果。
    const params: RunParams = {
      ...input.params,
      theme: input.params.theme ?? (input.articleId ? this.tables.articles.get(input.articleId)?.theme : undefined) ?? defaultForNewManuscript(this.settings.defaultTheme),
      imageCount: input.params.imageCount ?? DEFAULT_IMAGE_COUNT,
      llm: { ...this.settings.llmDefault, ...(input.params.llm ?? {}) },
    };
    const runId = input.runId ?? 'run_' + randomUUID().replaceAll('-', '').slice(0, 12);
    const expectedUpdatedAt = input.articleId ? this.getArticle(input.articleId).updatedAt : undefined;
    const grant = this.articles.reserveRunResult(runId, input.articleId);
    const { done } = this.engine.begin({
      expectedUpdatedAt, runId,
      onProduced: ({ markdown, runId: producingRun, signal }) => {
        const write = () => this.articles.persistProduced(markdown, producingRun, expectedUpdatedAt, grant, signal);
        return input.withResultAccess ? input.withResultAccess(write) : write();
      },
      beforeModelCall: input.beforeModelCall,
      beforeImages: async () => {
        this.deps.assertRunAccountActive?.();
        await input.beforeImages?.();
      },
      trigger: input.trigger,
      params,
      ...(input.articleId ? { articleId: input.articleId } : {}),
      ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
    });
    void done.finally(() => this.articles.releaseRunResult(grant)).catch((error) => {
      const serviceError = toServiceError(error);
      this.logger.error(truncateMessage(redactLogText(`run ${runId} 执行异常（${serviceError.code}）：${serviceError.message}`)));
    });
    return { runId };
  }

  cancelRun(runId: string): { ok: boolean } {
    return { ok: this.engine.cancel(runId) };
  }

  /** chat-integration M1：等待 run 到终态（wewrite_run 工具 execute 等终态用；未知 runId → undefined）。 */
  async runCompletion(runId: string): Promise<RunRecord | undefined> {
    return this.engine.awaitDone(runId);
  }

  /** chat-integration M2 消费面：run 详情（RunSummary + steps + topic，run/detail RPC 透传）。runId/callId 二选一。 */
  runDetail(selector: { runId?: string; callId?: string }): RunDetail {
    const runId = selector.runId ?? (selector.callId ? this.callBindings.resolve(selector.callId) : undefined);
    const record = runId ? this.runStore.get(runId) : undefined;
    const hint = selector.callId ? `callId: ${selector.callId}` : `runId: ${selector.runId ?? ''}`;
    if (!record) throw new WewriteServiceError('run-not-found', `运行记录不存在（${hint}）`);
    return runToDetail(record);
  }

  /** M2 callId 兜底链锚点：工具 execute 绑宿主 callId → runId。 */
  bindRunCall(callId: string, runId: string): void { this.callBindings.bind(callId, runId); }

  lookupArticleTitle(articleId: string): string { // 推送审批 reason 同步内存查（architecture §4.4）
    const record = articleId && !this.articles.isDeleted(articleId) ? this.tables.articles.get(articleId) : undefined;
    return typeof record?.title === 'string' ? record.title : '';
  }

  // ── articles / schedules（委托 store）─────────────────────────────────────

  listArticles(): ArticleListItem[] {
    return this.articles.list();
  }

  articleBodyImages(id: string) {
    const article = this.getArticle(id);
    return new Map(article.bodyImageIds.map(key => [key, () => {
      const image = this.tables.images.get(key);
      return image?.articleId === id && image.kind === 'body' && image.id === key ? image : undefined;
    }] as const));
  }

  getArticle(id: string): ArticleDetail {
    return this.articles.get(id);
  }

  revisionRuns(id: string) { return this.articles.revisionRuns(id); }
  currentArticleVersion(id:string) { return this.articles.currentVersion(id); }
  currentRevisionRuns(id: string) { return this.articles.currentRevisionRuns(id); }
  articleHistory(id: string, allowed = new Set(this.revisionRuns(id))) { return this.articles.history(id,allowed); }
  restoreArticle(id: string, number: number, expectedUpdatedAt: string, allowed = new Set(this.revisionRuns(id))) {
    return this.articles.restore(id, number, expectedUpdatedAt, allowed);
  }
  applyLayout(...args: Parameters<ArticleStore['applyLayout']>) { return this.articles.applyLayout(...args); }
  sealArticle(id: string, expectedUpdatedAt: string, signedVersion?:string) { return this.articles.seal(id, expectedUpdatedAt, signedVersion); }

  createV3Article(sessionId:string,title:string,markdown:string){
    return this.articles.createFromV3(sessionId,title,markdown);
  }

  saveArticle(input: ArticleSaveInput, strictExisting=false): Promise<ArticleDetail> {
    return this.articles.save(input, strictExisting);
  }

  openLibraryArticle(sourceId: string, version: number, title: string, markdown: string): Promise<ArticleDetail> {
    return this.articles.openLibraryArticle(sourceId, version, title, markdown);
  }

  isArticleDeleted(id: string) { return this.articles.isDeleted(id); }
  deleteArticle(id: string, expectedUpdatedAt?: string, authorize?: () => Promise<void>) {
    return this.articles.delete(id, expectedUpdatedAt, authorize);
  }
  recoverArticle(id: string, deletedAt: string, authorize?: () => Promise<void>) {
    return this.articles.recover(id, deletedAt, authorize);
  }

  previewArticle(input: { id: string } | { markdown: string; theme: string; title?: string; digest?: string }): { html: string } {
    return this.articles.preview(input);
  }

  saveSchedule(input: { id?: string; name: string; rrule: string; timeZone: string; params: RunParams; enabled: boolean }): Promise<ScheduleViewModel> {
    return this.schedules.save(input);
  }

  deleteSchedule(id: string): Promise<{ deleted: boolean }> { return this.schedules.delete(id); }

  toggleSchedule(id: string, enabled: boolean): Promise<ScheduleViewModel> {
    return this.schedules.toggle(id, enabled);
  }

  runScheduleNow(id: string): { runId: string } { return this.schedules.runNow(id); }

  private async claimOccurrence(key: string): Promise<boolean> {
    return this.serialize(async () => {
      if (this.state.claimedOccurrences.includes(key)) return false;
      this.state = { ...this.state, claimedOccurrences: [...this.state.claimedOccurrences, key].slice(-500) };
      await this.persistState();
      return true;
    });
  }

  /** AC-M1-12 单一真源总开关（显式设置 > 插件 config 默认）；翻转通知供热回收。 */
  agentToolsEnabled(): boolean { return this.agentToolsGate.enabled(); }
  onAgentToolsChanged(listener: (enabled: boolean) => void): () => void { return this.agentToolsGate.subscribe(listener); }

  async getConfig(credentialRefs?: readonly string[]): Promise<ConfigView> { // AC-M1-12：投影闸门真值（未显式设置时= config 默认，非物化 false）
    return buildConfigView({ ...this.settings, agentToolsEnabled: this.agentToolsEnabled() }, await this.describeCredentials(credentialRefs));
  }

  async setConfig(patch: Record<string, unknown>, credentialRefs?: readonly string[]): Promise<ConfigView> {
    return this.serialize(async () => {
      const gateBefore = this.agentToolsEnabled();
      const parsed = SettingsRecordSchema.safeParse({ ...this.state.settings, ...patch });
      if (!parsed.success) {
        throw new WewriteServiceError('config-invalid', `设置校验失败：${parsed.error.issues[0]?.message ?? '未知问题'}`);
      }
      if (patch.imageProviders !== undefined) {
        if (parsed.data.imageProviders.some(entry => !isStudioImageProvider(entry.providerId))) {
          throw new WewriteServiceError('config-invalid', '请选择设置页中可用的图片供应商。');
        }
        // Keep retired entries for rollback. Only the supported entries are exposed or used.
        parsed.data.imageProviders.push(...this.state.settings.imageProviders.filter(entry => !isStudioImageProvider(entry.providerId)));
      }
      assertBusinessData(parsed.data);
      if (JSON.stringify(this.settings.llmDefault) !== JSON.stringify(parsed.data.llmDefault)) this.modelActivity.text.reset();
      if (JSON.stringify(this.state.settings.imageProviders) !== JSON.stringify(parsed.data.imageProviders)) this.modelActivity.images.reset();
      this.state = { ...this.state, settings: parsed.data, ...(Object.prototype.hasOwnProperty.call(patch, 'agentToolsEnabled') ? { agentToolsTouched: true } : {}) }; // AC-M1-12：显式写开关即打 touched
      await this.persistState();
      const gateAfter = this.agentToolsEnabled();
      if (gateAfter !== gateBefore) this.agentToolsGate.notify(gateAfter);
      return this.getConfig(credentialRefs);
    });
  }

  async setCredential(ref: string, value: string, expectedBase?: string): Promise<{ ok: boolean }> {
    if (ref.toUpperCase() === sectorCredentialRef) {
      throw new WewriteServiceError('config-invalid', '请通过知乎开放平台设置保存专用凭据');
    }
    const policy = ownedCredentials.get(ref);
    if (!policy || policy.purpose === 'zhihu') throw Error('未知插件凭据引用');
    const base = this.settings.imageProviders.find(entry => entry.providerId === policy.purpose)?.baseUrl;
    const target = policy.purpose === 'wechat' ? wechatTarget(this.settings.wechatApiBaseUrl) : imageTarget(policy.purpose, base);
    const expected = policy.purpose === 'wechat' ? wechatTarget(expectedBase) : imageTarget(policy.purpose, expectedBase);
    if (target.origin !== expected.origin) throw Error('接收域名已改变，请重新核对当前设置');
    await this.deps.credentials.set(ref, value, target);
    if (ref !== CREDENTIAL_REFS.wechatSecret) this.modelActivity.images.reset();
    return { ok: true };
  }

  async describeCredentials(credentialRefs?: readonly string[]): Promise<Record<string, { configured: boolean; writable: boolean }>> {
    const refs = new Set(credentialRefs ?? [CREDENTIAL_REFS.wechatSecret, ...STUDIO_IMAGE_PROVIDERS.map(CREDENTIAL_REFS.image),
      ...this.settings.imageProviders.map(provider => provider.credentialRef)]);
    const descriptors: Record<string, { configured: boolean; writable: boolean }> = {};
    for (const ref of refs) {
      const raw = await Promise.resolve(this.deps.credentials.describe(ref));
      descriptors[ref] = { configured: raw?.configured ?? false, writable: raw?.writable ?? true };
    }
    return descriptors;
  }

  async listDetailedLlmProviders(): Promise<{ id: string; name: string; models: string[]; isAccountProvider: boolean }[]> {
    const rawProviders = await Promise.resolve(this.deps.llm.listProviders?.() ?? []);
    const providers = Array.isArray(rawProviders) ? rawProviders : [];
    const result: { id: string; name: string; models: string[]; isAccountProvider: boolean }[] = [];
    for (const entry of providers) {
      const listing = entry as { id?: string; name?: string };
      const id = String(listing?.id ?? listing?.name ?? entry ?? '').trim();
      if (!id) continue;
      const name = typeof listing?.name === 'string' && listing.name.trim() ? listing.name.trim() : id;
      const rawModels = await Promise.resolve(this.deps.llm.listModels?.(id) ?? []);
      const models = (Array.isArray(rawModels) ? rawModels : [])
        .map((model) => String((model as { id?: string })?.id ?? model).trim())
        .filter(Boolean);
      result.push({
        id,
        name,
        models,
        isAccountProvider: id === 'deepseek-account',
      });
    }
    return result;
  }

  async listLlmOptions(): Promise<{ providers: { id: string; models: string[] }[] }> {
    const detailed = await this.listDetailedLlmProviders();
    return { providers: detailed.map(({ id, models }) => ({ id, models: [...models] })) };
  }

  // ── wechat / lifecycle ─────────────────────────────────────────────────────

  private weChatFlowDeps(): WeChatFlowDeps {
    const {wechatAppId, wechatApiBaseUrl, wechatAuthor} = this.settings;
    let secret = '';
    return {
      articles: this.tables.articles,
      images: this.tables.images,
      clientDeps: {
        ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
        getCredentials: () => ({ appId: wechatAppId, secret }),
        getSettings: () => ({ apiBaseUrl: wechatApiBaseUrl, author: wechatAuthor }),
      },
      refreshSecret: async () => {
        const resolved = await Promise.resolve(this.deps.credentials.resolve(CREDENTIAL_REFS.wechatSecret, wechatTarget(wechatApiBaseUrl)));
        secret = unwrapCredential(resolved) ?? '';
      },
      serialize: <T,>(operation: () => Promise<T>) => this.serialize(operation),
      now: this.nowFn,
      events: this.pushEventDeps(),
    };
  }

  async pushArticleDraft(articleId: string): Promise<PushDraftResult> {
    return pushArticleDraft(this.weChatFlowDeps(), articleId);
  }
  async markDraftReceipt(id:string,attempt:DraftAttempt) {
    await this.serialize(async()=>{
      const current=this.tables.articles.get(id);
      if (!current || !attempt.mediaId || attempt.state!=='verified' || sourceVersion(current)!==attempt.sourceVersion ||
          articleLayout(current).revision!==attempt.layoutRevision || current.platformReceipt?.mediaId===attempt.mediaId) return;
      await this.tables.articles.put(id,{...current,wechatMediaId:attempt.mediaId,thumbMediaId:attempt.thumbMediaId,
        platformReceipt:{sourceVersion:attempt.sourceVersion,layoutRevision:attempt.layoutRevision,mediaId:attempt.mediaId,receivedAt:attempt.at}});
    });
  }

  async diagnoseWeChat(): Promise<DiagnoseResult> {
    return diagnoseWeChat(this.weChatFlowDeps());
  }

  // ── 封面（v0.5.6）：推送硬门槛的可操作补位 ─────────────────────────────────

  private coverDeps(): CoverDeps {
    return {
      articles: this.tables.articles,
      images: this.tables.images,
      generateImages: (input) => this.imagesGenerator.generate(input),
      bindImages: (articleId, bound) => this.articles.bindImages(articleId, bound),
      serialize: <T,>(operation: () => Promise<T>) => this.serialize(operation),
      now: this.nowFn,
    };
  }

  async generateCover(articleId: string): Promise<ArticleDetail> {
    const deps = this.coverDeps();
    const record = await generateCover({
      ...deps, bindImages: (id, bound) => this.withActiveRunAccount(() => deps.bindImages(id, bound)),
    }, articleId);
    return this.articles.get(record.id);
  }

  async bindCover(input: { articleId: string; base64: string; mime: string }): Promise<ArticleDetail> {
    const record = await bindUploadedCover(this.coverDeps(), input);
    return this.articles.get(record.id);
  }

  coverPreview(articleId: string): { base64: string; mime: string; bytes: number } {
    return readCoverPreview(this.coverDeps(), articleId);
  }

  readImageRecord(imageId: string): ImageRecord | undefined {
    return this.tables.images.get(imageId);
  }

  async wechatVariant(source: ImageRecord, mode: 'wechat-body' | `wechat-wide:${number}:${number}`) {
    const bytes = Buffer.from(source.base64, 'base64');
    const id = 'img_wx_' + createHash('sha256').update(source.id + ':' + mode + ':v1:').update(bytes).digest('hex');
    const existing = this.tables.images.get(id);
    if (existing && existing.articleId === source.articleId) return existing;
    const image = await decodeDocument(mode, bytes);
    const record: ImageRecord = {v:1, id, articleId:source.articleId, kind:source.kind, mime:image.mime,
      base64:image.base64, provider:source.provider, model:source.model, prompt:source.prompt,
      dimensions:{width:image.width,height:image.height,sourceWidth:image.sourceWidth,sourceHeight:image.sourceHeight},
      originalImageId:source.id, createdAt:this.nowFn().toISOString()};
    await this.serialize(() => this.tables.images.put(id, record));
    return record;
  }

  async generateSingleImage(input: SingleImageRequest): Promise<ImageRecord> {
    return this.imagesGenerator.generateSingle(input);
  }

  async storeUploadedImage(input: {
    articleId: string;
    kind: 'cover' | 'body';
    mime: string;
    base64: string;
    prompt: string;
    origin?: Pick<ImageRecord,'provider'|'model'>;
  }): Promise<ImageRecord> {
    const record: ImageRecord = {
      v: 1,
      id: `img_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      articleId: input.articleId,
      kind: input.kind,
      mime: input.mime,
      base64: input.base64,
      provider: input.origin?.provider ?? 'manual',
      model: input.origin?.model ?? 'upload',
      prompt: input.prompt,
      createdAt: this.nowFn().toISOString(),
    };
    await this.serialize(async () => {
      await this.tables.images.put(record.id, record);
    });
    return record;
  }

  async replaceArticleImages(
    articleId: string,
    patch: { readonly coverImageId?: string; readonly bodyImageIds?: readonly string[]; markdown?: string; expectedUpdatedAt?: string },
  ): Promise<ArticleDetail> {
    return this.articles.replaceImages(articleId, patch);
  }

  // ── 推送留痕（v0.5.6 转化度量）────────────────────────────────────────────

  private pushEventDeps(): PushEventDeps {
    return { table: this.tables.push_events, now: this.nowFn };
  }

  listPushEvents(query: { limit?: number; articleId?: string } = {}): PushEvent[] {
    return listPushEventViews(this.pushEventDeps(), query);
  }

  startScheduler(): void { this.scheduler.start(); }

  async pruneRunHistory(): Promise<void> {
    const kept = pruneTerminalRuns(this.runStore.all(), this.settings.runHistoryLimit);
    const keptIds = new Set(kept.map((run) => run.id));
    for (const run of this.runStore.all()) {
      if (!keptIds.has(run.id)) await this.tables.runs.delete(run.id);
    }
  }

  async dispose(): Promise<void> {
    this.scheduler.stop();
    this.callBindings.clear();
    await this.deps.domain.close().catch(() => undefined);
  }
}
