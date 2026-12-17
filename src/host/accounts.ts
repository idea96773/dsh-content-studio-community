import { z } from 'zod';
import { DEFAULT_LAYOUT_THEME, isAvailableLayoutTheme } from '../shared/layout-theme';
import type { ConvertInput } from '../render/convert';
import { renderHealth } from '../render/render-health';
import { renderArticleImages } from './article-images';
import type { CheckExportImages } from './library-article-preview';
import { libraryArticleSource } from '../shared/library-article';
import { DailyProduction } from './daily-production';
import { dailyCommands, type DailyMethod } from '../shared/daily-production';
import { visualArtRequest } from '../shared/visual-art';
import { generateVisualArt } from './visual-art';
import { LocalImageError } from './providers/image-response';
import { DeliveryStore, type ArticleReader, type DeliveryAccess } from './delivery-store';
import { progressScope, type ArticleProgress } from '../shared/article-progress';
import { sourceVersion as progressSourceVersion } from './delivery-content';
import { medicalTrack, type EvidencePurpose } from './medical-evidence';
import { deliveryCommands } from '../shared/delivery';
import { skillCommands } from '../shared/studio-skills';
import { usageQuery } from '../shared/model-usage';
import { ModelUsage } from './model-usage';
import { StudioSkills } from './studio-skills';
import { StrategyStore } from './strategies';
import { LaunchPlanStore, checkPlanRevision, checkStrategy } from './launch-plans';
import { launchCommands } from '../shared/launch-plan';
import { calendarCommands } from '../shared/editorial-calendar';
import { EditorialCalendarStore } from './editorial-calendar';
import { AccountTitleLab } from './account-title-lab';
import { V3Workflow } from './v3-workflow';
import { V3VisualsService } from './v3-visuals';
import { Last30DaysService, type Last30DaysExec } from './last30days';
import { V3DistributionService } from './v3-distribution';
import { AccountLibrary } from './account-library';
import { strategySave, strategyRead } from '../shared/strategy';
import { randomUUID } from 'node:crypto';
import {
  AccountDirectory,
  accountCommands,
  EMPTY_DIRECTORY,
  type AccountCommand,
  type AccountFields,
  type AccountProfile,
} from '../shared/accounts';
import { domainSpec } from './domain';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import { WeWriteService, type ServiceDeps } from './service';
import { SharedSettingsService } from './shared-settings';
import { AccountWechatDrafts } from './wechat/account-drafts';
import { WeChatApiError } from './wechat/client';
import { wechatDraftCommands, type WechatDraftMethod } from '../shared/wechat-draft';
import type { SharedSettingsCommand } from '../shared/shared-settings';
import type {sectorReviewCommands} from '../shared/sector-research';
import { SectorDiscovery } from './sector-discovery';
import { HotspotResearchService } from './hotspot-research';
import type { HotspotResearchCommand } from '../shared/hotspot-research';
import { StrategyAssistantService } from './strategy-assistant';
import type { StrategyAssistantCommand } from '../shared/strategy-assistant';
import type { PeerList } from '../shared/peer-research';
import { CREDENTIAL_REFS, STUDIO_IMAGE_PROVIDERS } from '../shared/image-provider-ids';

export const directorySpec = {
  name: 'dsh_studio_accounts',
  version: 1,
  global: { schema: AccountDirectory, initial: EMPTY_DIRECTORY },
  tables: { layout_defaults: { valueSchema: z.string() } },
} as const;

const allowed = new Set([
  'snapshot',
  'article/list',
  'article/get',
  'article/history',
  'article/restore',
  'article/save',
  'article/delete',
  'article/recover',
  'article/preview',
  'article/rewrite',
  'run/start',
  'run/detail',
  'run/cancel',
  'image/coverPreview',
  'image/bindCover',
  'image/generateCover',
  'hotspots/fetch',
  'hotspots/digestItem',
  'config/get',
  'llm/options',
]);
const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();

export class StudioAccounts {
  private readonly strategies: StrategyStore;
  private readonly plans: LaunchPlanStore;
  private readonly calendars: EditorialCalendarStore;
  readonly titleLab: AccountTitleLab;
  readonly workflow: V3Workflow;
  readonly visuals: V3VisualsService;
  readonly last30days: Last30DaysService;
  readonly distribution: V3DistributionService;
  readonly library: AccountLibrary;
  private state: AccountDirectory;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly editTickets = new Map<string | null, Map<string, string>>();
  ticket(scope: string | null, id: string, service: WeWriteService) {
    this.assertAccess(scope, 'article/get', id);
    service.getArticle(id);
    const tickets = this.editTickets.get(scope) ?? new Map<string, string>();
    const ticket = tickets.get(id) ?? randomUUID();
    tickets.set(id, ticket);
    this.editTickets.set(scope, tickets);
    return ticket;
  }
  readonly sector: SectorDiscovery;
  readonly dailyProduction: DailyProduction;
  private readonly deliveries: DeliveryStore;
  private readonly wechatDrafts: AccountWechatDrafts;
  private readonly usage: ModelUsage;
  private readonly skills: StudioSkills;
  private readonly shared: SharedSettingsService;
  private readonly hotspotResearchService: HotspotResearchService;
  readonly strategyAssistant: StrategyAssistantService;
  private scopes = new Map<string, Promise<WeWriteService>>();
  constructor(
    private readonly registry: StorageDomainHandle,
    private readonly domains: StorageDomainService,
    private readonly workspace: WeWriteService,
    private readonly deps: Omit<ServiceDeps, 'domain'> & {
      last30DaysExec?: Last30DaysExec;
      last30DaysScript?: () => string | null;
    },
    nativeSessionAvailable: (id: string) => Promise<boolean> = async () => false,
  ) {
    this.sector = new SectorDiscovery(domains,deps.credentials,id=>this.activeScope(id));
    this.wechatDrafts = new AccountWechatDrafts(domains, deps.credentials, deps.fetchImpl);
    this.usage = new ModelUsage(domains);
    this.skills = new StudioSkills(domains);
    this.shared = new SharedSettingsService({
      workspace: this.workspace,
      credentials: this.deps.credentials,
      llm: this.deps.llm,
      ...(this.deps.deepseekAccount ? { deepseekAccount: this.deps.deepseekAccount } : {}),
      ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
      ...(this.deps.now ? { now: this.deps.now } : {}),
      currentAccount: () => this.current,
      assertWritableScope: (accountId) => {
        this.assertCurrent(accountId);
        if (accountId && this.profile(accountId).status !== 'active') throw Error('归档账号只读');
      },
    });
    this.strategies = new StrategyStore(domains);
    this.plans = new LaunchPlanStore(domains);
    this.calendars = new EditorialCalendarStore(domains);
    this.library = new AccountLibrary(domains, {
      // Callers verify the active account or a bound editor ticket under the account lock.
      writer: (id) => this.accountService(id),
      activeRun: id=>{ if(this.profile(id).status!=='active')throw Error('账号已归档'); },
      active: (id) => this.activeScope(id),
      strategy: (id) => this.strategies.read(id),
      writingSkills: (id:string) => this.skills.execution(id),
      serialize: (action) => this.serialize(action),
    });
    this.workflow = new V3Workflow(domains,{
      active:id=>this.activeScope(id), lock:fn=>this.serialize(fn), writer:id=>this.accountService(id),
      library:this.library, audience:async id=>{
        const strategy=(await this.strategies.read(id))?.strategy;
        return [this.profile(id).track, strategy?.position, strategy?.readers].filter(Boolean).join('\n');
      },
    });
    this.visuals = new V3VisualsService(domains, {
      active: (id) => this.activeScope(id),
      lock: (fn) => this.serialize(fn),
      writer: (id) => this.accountService(id),
      audience: async (id) => {
        const strategy = (await this.strategies.read(id))?.strategy;
        return [this.profile(id).track, strategy?.position, strategy?.readers].filter(Boolean).join('\n');
      },
      allowsArticle: async (account, articleId, purpose, provider) => {
        if (!(await this.library.canDeliverArticle(account, articleId, purpose, provider))) return false;
        if (purpose !== 'local') {
          await this.checkEvidenceUse(account, await this.accountService(account), articleId, purpose, provider);
        }
        return true;
      },
    });
    this.last30days = new Last30DaysService(domains, {
      active: (id) => this.activeScope(id),
      lock: (fn) => this.serialize(fn),
      ...(this.deps.last30DaysExec ? { execScript: this.deps.last30DaysExec } : {}),
      ...(this.deps.last30DaysScript ? { resolveScript: this.deps.last30DaysScript } : {}),
      ...(this.deps.now ? { now: this.deps.now } : {}),
    });
    this.distribution = new V3DistributionService(domains, {
      active: (id) => this.activeScope(id),
      lock: (fn) => this.serialize(fn),
      writer: (id) => this.accountService(id),
      audience: async (id) => {
        const strategy = (await this.strategies.read(id))?.strategy;
        return [this.profile(id).track, strategy?.position, strategy?.readers].filter(Boolean).join('\n');
      },
      allowsArticle: async (account, articleId, purpose, provider) => {
        if (!(await this.library.canDeliverArticle(account, articleId, purpose, provider))) return false;
        if (purpose !== 'local') {
          await this.checkEvidenceUse(account, await this.accountService(account), articleId, purpose, provider);
        }
        return true;
      },
      ...(this.deps.now ? { now: this.deps.now } : {}),
    });
    this.library.v3ArticleAllowed=(account,article,purpose,provider)=>this.workflow.allows(account,article,purpose,provider);
    this.deliveries = new DeliveryStore(domains, (account,id,input,checkImages) => this.renderArticle(account,id,input,checkImages), {
      read:(account,id) => this.library.readEvidence(account,id),
      medical:async (account,id) => medicalTrack.test(this.profile(account).track) ||
        (await this.strategies.read(account))?.strategy.source.template === 'medical' || this.library.medicalBrief(account,id),
      allowed:(account,rights,purpose,provider) => this.library.evidenceAllowed(account,rights,purpose,provider),
    }, (account,article) => this.visuals.packageAssets(account,article));
    const backgroundActive = (id:string) => {
      if (this.profile(id).status !== 'active') throw Error('账号已归档');
    };
    this.dailyProduction = new DailyProduction(domains,{
      ...this.library.dailyWork({
        active:backgroundActive,
        writer:async id=>{ backgroundActive(id); const service=await this.accountService(id); backgroundActive(id); return service; },
      }),
      active:id=>this.state.accounts.some(a=>a.account_id===id && a.status==='active'),
      serialize:fn=>this.serialize(fn), warn:message=>this.deps.logger?.warn(message),
    },deps.now);
    this.titleLab = new AccountTitleLab(domains, {
      serialize: (action) => this.serialize(action),
      activeAccount: (id) => { this.activeScope(id); return this.profile(id); },
      strategy: (id) => this.strategies.read(id),
      articles: (id) => this.resolve(id, 'article/get'),
      textModel: () => this.workspace.settings.llmDefault,
      allowArticle:async (account,id,purpose) => {
        if (!await this.library.canDeliverArticle(account,id,purpose)) return false;
        if (purpose === 'model') await this.checkEvidenceUse(account,await this.accountService(account),id,purpose);
        return true;
      },
    });
    this.hotspotResearchService = new HotspotResearchService({
      domains,
      ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
      ...(this.deps.now ? { now: this.deps.now } : {}),
      getLegacyAggregatorUrl: () => this.workspace.settings.hotspotAggregatorUrl ?? '',
      currentAccount: () => this.current,
      assertWritableScope: (accountId) => {
        this.assertCurrent(accountId);
        if (accountId && this.profile(accountId).status !== 'active') throw Error('归档账号只读');
      },
      listPeerItems: async (accountId) => {
        const list = (await this.library.peer(
          'peer/list',
          { account_id: accountId },
          new AbortController().signal,
        )) as PeerList;
        return list.items
          .filter((item): item is typeof item & { status: 'reviewed' | 'pending' | 'stale' } => item.status !== 'restricted')
          .map((item) => ({
            id: item.id,
            title: item.title,
            publisher: item.publisher,
            date: item.date,
            question: item.question,
            tags: item.tags,
            status: item.status,
          }));
      },
    });
    this.strategyAssistant = new StrategyAssistantService({
      displayAccountName: id => this.state.accounts.find(account => account.account_id === id)?.name,
      domains,
      nativeSessionAvailable,
      serialize: (action) => this.serialize(action),
      currentAccount: () => this.current,
      activeAccountProfile: (accountId) => {
        this.activeScope(accountId);
        return this.profile(accountId);
      },
      agentToolsEnabled: () => this.workspace.agentToolsEnabled(),
      readStrategy: (accountId) => this.strategies.read(accountId),
      saveStrategy: (accountId, revision, strategy) => this.strategies.save(accountId, revision, strategy),
      readLaunchBook: (accountId) => this.plans.read(accountId),
      saveLaunchPlan: async (accountId, revision, strategyRevision, plan) => {
        const strategy = await this.strategies.read(accountId);
        checkStrategy(strategy, strategyRevision);
        return this.plans.save(accountId, revision, strategy, plan);
      },
      confirmLaunchPlan: async (accountId, revision) => {
        const strategy = await this.strategies.read(accountId);
        return this.plans.transition(accountId, revision, 'confirmed', strategy);
      },
      readCalendar: (accountId) => this.calendars.read(accountId),
      importCalendar: async (accountId, calendarRevision, planId, planRevision) => {
        const book = await this.plans.read(accountId);
        const target = [book.current, ...book.history].find(
          (row) => row && row.id === planId && row.revision === planRevision && row.status === 'confirmed',
        );
        if (!target) throw Error('请先确认起步计划再导入内容排期');
        const cal = await this.calendars.read(accountId);
        if (cal.revision !== calendarRevision) throw Error('内容排期版本已变更，请重试');
        return (await this.calendars.sync(cal, target, planId, planRevision, true)) as Awaited<ReturnType<EditorialCalendarStore['read']>>;
      },
      ...(this.deps.now ? { now: this.deps.now } : {}),
    });
    this.state = AccountDirectory.parse(registry.global.get() ?? EMPTY_DIRECTORY);
    if (
      this.state.current &&
      !this.state.accounts.some((a) => a.account_id === this.state.current && a.status === 'active')
    )
      throw new Error('账号索引无效，请恢复账号索引备份');
  }
  get current() {
    return this.state.current;
  }
  directory() {
    const directory = structuredClone(this.state);
    for (const account of directory.accounts) {
      const theme = this.registry.table('layout_defaults').get(account.account_id);
      if (isAvailableLayoutTheme(theme)) account.layoutTheme = theme;
    }
    return directory;
  }
  assertCurrent(id: string | null) {
    if (this.current !== id) throw new Error('工作账号已切换，请刷新工作台后重试');
  }
  private profile(id: string) {
    const profile = this.state.accounts.find((a) => a.account_id === id);
    if (!profile) throw new Error('账号不存在');
    return profile;
  }
  private validateUnique(fields: AccountFields, id?: string) {
    if (
      this.state.accounts.some(
        (a) => a.account_id !== id && normalize(a.name) === normalize(fields.name),
      )
    )
      throw new Error('账号名称已存在（含归档账号）');
    if (
      fields.platformId &&
      this.state.accounts.some(
        (a) => a.account_id !== id && normalize(a.platformId) === normalize(fields.platformId),
      )
    )
      throw new Error('公众号 ID 已被其他档案使用');
  }
  private checkRevision(profile: AccountProfile, revision: string) {
    if (profile.updatedAt !== revision) throw new Error('档案已被更新，请重新打开后编辑');
  }
  async command(method: AccountCommand, raw: unknown): Promise<AccountDirectory> {
    if (method === 'accounts/list') {
      accountCommands[method].parse(raw);
      await this.tail;
      return this.directory();
    }
    const write = async () => {
      let accounts = this.state.accounts;
      let current = this.current;
      const replace = (next: AccountProfile) => {
        accounts = accounts.map((a) => (a.account_id === next.account_id ? next : a));
      };
      const timestamp = (previous?: string) =>
        new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
      switch (method) {
        case 'accounts/layoutTheme': {
          const { id, theme, expected, migrate } = accountCommands[method].parse(raw);
          this.activeScope(id);
          const table = this.registry.table('layout_defaults');
          const existing = table.get(id);
          const currentTheme = isAvailableLayoutTheme(existing) ? existing : null;
          if (migrate && currentTheme) return this.directory();
          if (currentTheme !== expected) throw Error('账号默认风格已变更，请刷新后重试');
          await table.put(id, theme);
          return this.directory();
        }
        case 'accounts/create': {
          const fields = accountCommands[method].parse(raw);
          this.validateUnique(fields);
          const now = timestamp();
          accounts = [
            ...accounts,
            {
              ...fields,
              account_id: 'acct_' + randomUUID().replaceAll('-', ''),
              platform: '微信公众号',
              status: 'active',
              createdAt: now,
              updatedAt: now,
            },
          ];
          break;
        }
        case 'accounts/select': {
          const { id, expected } = accountCommands[method].parse(raw);
          this.assertCurrent(expected);
          if (id && this.profile(id).status !== 'active') throw new Error('归档账号不能设为当前账号');
          current = id;
          break;
        }
        case 'accounts/edit': {
          const { id, fields, updatedAt } = accountCommands[method].parse(raw);
          const profile = this.profile(id);
          this.checkRevision(profile, updatedAt);
          this.validateUnique(fields, id);
          replace({ ...profile, ...fields, updatedAt: timestamp(updatedAt) });
          break;
        }
        case 'accounts/archive':
        case 'accounts/restore': {
          const input = accountCommands[method].parse(raw);
          const profile = this.profile(input.id);
          this.checkRevision(profile, input.updatedAt);
          if (method === 'accounts/archive')
            this.assertCurrent(accountCommands[method].parse(raw).expected);
          const status = method === 'accounts/archive' ? 'archived' : 'active';
          replace({ ...profile, status, updatedAt: timestamp(input.updatedAt) });
          if (current === input.id && status === 'archived') current = null;
          break;
        }
      }
      const next = AccountDirectory.parse({ accounts, current });
      await this.registry.global.set(next);
      if (next.current !== this.current) this.library.discardPreview();
      this.state = next;
      if (method === 'accounts/archive') this.editTickets.delete(accountCommands[method].parse(raw).id);
      return this.directory();
    };
    return this.serialize(write);
  }
  async strategy(method: string, raw: unknown) {
    if (method === 'strategy/save') {
      const checked = strategySave.safeParse(raw);
      if (!checked.success) throw new Error(checked.error.issues[0].message);
      const input = checked.data;
      return this.serialize(async () => {
        this.assertCurrent(input.account_id);
        if (this.profile(input.account_id).status !== 'active') throw new Error('归档账号只读');
        return this.strategies.save(input.account_id, input.revision, input.strategy);
      });
    }
    const { account_id } = strategyRead.parse(raw);
    return this.serialize(async () => {
      this.profile(account_id);
      if (method === 'strategy/status') return { configured: !!(await this.strategies.read(account_id)) };
      this.assertCurrent(account_id);
      return this.strategies.read(account_id);
    });
  }
  private activeScope(id:string) {
    this.assertCurrent(id);
    if (this.profile(id).status !== 'active') throw Error('归档账号只读');
  }
  private usageObserver(id: string) {
    return this.usage.observer(id, () => this.deps.logger?.warn('模型调用计数未能写入'));
  }
  usageReport(raw: unknown) {
    const { account_id, month } = usageQuery.parse(raw);
    return this.serialize(async () => { this.activeScope(account_id); return this.usage.list(account_id, month); });
  }
  sharedSettings(method: SharedSettingsCommand, raw: unknown, signal?: AbortSignal) {
    return this.shared.dispatch(method, raw, signal);
  }
  async visualArt(raw:unknown,signal:AbortSignal){
    const value=visualArtRequest.parse(raw);
    const check=async()=>{
      const view=await this.serialize(async()=>{
        this.activeScope(value.account_id);
        return this.deliveries.call('delivery/read',{account_id:value.account_id,articleId:value.articleId,purpose:'image'},
          await this.resolve(value.account_id,'article/get'),(id,purpose)=>this.library.canDeliverArticle(value.account_id,id,purpose,value.provider),signal,undefined,value.provider);
      });
      if(!('approved' in view) || !view.approved || view.sourceVersion!==value.sourceVersion)throw Error('请先复核当前母稿版本与图片使用权限');
      if(value.excerpt && !view.article.markdown.includes(value.excerpt))throw Error('所选摘录与已审母稿不一致，请重新选择原句。');
    };
    await check();signal.throwIfAborted();
    const model = this.workspace.settings.imageProviders.find(item => item.providerId === value.provider)?.model;
    const observed = this.usageObserver(value.account_id)('image', value.provider, model || '供应商默认');
    const activity = this.workspace.modelActivity.images.begin(value.provider);
    const image = await generateVisualArt(value, this.workspace.settings, this.deps, signal, this.workspace.imageAspect(value.provider)).catch(error => {
      if (error instanceof LocalImageError && error.beforeRequest) throw error;
      if (!signal.aborted) { observed('error'); activity('error'); }
      throw error;
    });
    observed('verified'); activity('verified');
    await check();return image;
  }
  withRunningArticle<T>(account: string, action: () => Promise<T>) {
    return this.serialize(async () => {
      if (this.profile(account).status !== 'active') throw Error('账号已归档');
      return action();
    });
  }
  withRunResultAccess(checkSources: () => Promise<void>, write: () => Promise<string>) {
    return this.serialize(async () => {
      await checkSources();
      return write();
    });
  }
  withArticleAccess<T>(account: string | null, method: string, articleId: string | undefined, ticket: string | undefined, action: () => Promise<T>) {
    return this.serialize(async () => {
      this.assertAccess(account,method,articleId,ticket);
      return action();
    });
  }
  async daily(method:DailyMethod,raw:unknown) {
    const {account_id}=dailyCommands[method].parse(raw);
    return this.serialize(async()=>{ this.activeScope(account_id); return this.dailyProduction.command(method,raw); });
  }
  async skill(method:keyof typeof skillCommands,raw:unknown) {
    return this.serialize(async()=>{
      const {account_id}=skillCommands[method].parse(raw);
      this.activeScope(account_id);
      return this.skills.call(method,raw);
    });
  }
  async manuscriptHistory(account: string, service: WeWriteService, id: string) {
    const allowed = await this.library.allowedHistoryRuns(account,service,id);
    return this.deliveries.withSignedVersions(account, service.getArticle(id), service.articleHistory(id,allowed));
  }
  changeArticleDeletion(account: string | null, method: 'article/delete' | 'article/recover', id: string, timestamp?: string) {
    return this.serialize(async () => {
      const service = await this.resolve(account, method, id);
      const authorize = async () => {
        if (account && !await this.library.canChangeArticleDeletion(account, id)) {
          throw Error('母稿关联的来源、授权或选题已变化，请重新核对。');
        }
      };
      if (method === 'article/recover') return service.recoverArticle(id, timestamp!, authorize);
      const result = await service.deleteArticle(id, timestamp, authorize);
      if (result.deletedAt) this.editTickets.get(account)?.delete(id);
      return result;
    });
  }
  checkDraftEvidenceUse(account:string, service:WeWriteService, id:string, purpose:EvidencePurpose, provider?:string){
    return this.deliveries.checkDraftEvidenceUse(account,service.getArticle(id),purpose,provider);
  }
  checkEvidenceUse(account: string, service: WeWriteService, id: string, purpose: EvidencePurpose, provider?: string) {
    return this.deliveries.checkEvidenceUse(account,service.getArticle(id),purpose,provider);
  }
  async renderArticle(account: string, articleId: string | undefined, input: ConvertInput, checkImages?: CheckExportImages, metadataOnly = false) {
    const service = await this.accountService(account);
    const article = articleId ? service.getArticle(articleId) : undefined;
    const layout = { ...article?.layout, ...input, brand: this.profile(account).name };
    const source = articleId && libraryArticleSource(articleId);
    const generated = articleId ? service.articleBodyImages(articleId) : undefined;
    const visualAllowed = articleId ? await this.library.canDeliverArticle(account, articleId, 'visual') : undefined;
    const rendered = source
      ? await this.library.previewArticle(account, source, layout, checkImages, generated, visualAllowed, metadataOnly)
      : await renderArticleImages(layout, { generated, visualAllowed, metadataOnly }, checkImages);
    return { ...rendered, metrics: renderHealth(rendered.html) };
  }
  async articleImageDetail(account: string, article: ReturnType<WeWriteService['getArticle']>) {
    const {imageAssets, imageSummary} = await this.renderArticle(account, article.id, {...article, theme:DEFAULT_LAYOUT_THEME}, undefined, true);
    return { ...article, imageAssets, imageSummary };
  }
  async progressSummary(raw:unknown,signal:AbortSignal) {
    const {account_id:account}=progressScope.parse(raw);
    return this.serialize(async()=>{
      this.activeScope(account);
      const writer=await this.accountService(account);
      const hidden=await this.library.hiddenRecords(account,writer);
      const items:ArticleProgress[]=[];
      for(const summary of writer.listArticles()){
        signal.throwIfAborted();
        if(hidden.articleIds.has(summary.id))continue;
        const article=writer.getArticle(summary.id);
        const layout=article.layout, receipt=article.platformReceipt;
        items.push({article:summary,versionNumber:writer.currentArticleVersion(article.id),
          hasBody:Boolean(article.markdown.trim()),layoutRevision:layout?.revision ?? 0,
          // P05 renders the current manuscript with the article's saved layout options.
          layoutCurrent:!!layout?.revision && layout.theme===article.theme,
          draftReceived:!!receipt && receipt.mediaId===article.wechatMediaId && receipt.sourceVersion===progressSourceVersion(article)
            && receipt.layoutRevision===(layout?.revision ?? 0) && await this.wechatDrafts.matchesReceipt(account,article.id,receipt.mediaId,
              await this.visuals.wechatCover(account,article),article.status==='pushed'),
          visuals:await this.visuals.progress(account,writer,article),distribution:await this.distribution.progress(account,article)});
      }
      return {items};
    });
  }

  async delivery(method:keyof typeof deliveryCommands,raw:unknown, signal:AbortSignal) {
    const {account_id}=deliveryCommands[method].parse(raw);
    const scope=<T>(fn:(service:ArticleReader,access:DeliveryAccess)=>Promise<T>)=>this.serialize(async()=>{
      this.activeScope(account_id);
      return fn(await this.resolve(account_id,'article/get'), (id,purpose,provider)=>this.library.canDeliverArticle(account_id,id,purpose,provider));
    });
    if(method==='delivery/rewrite')return this.deliveries.rewrite(raw,signal,scope);
    return scope((service,access)=>this.deliveries.call(method,raw,service,access,signal));
  }
  wechatDraft(method:WechatDraftMethod,raw:unknown,signal:AbortSignal) {
    return this.serialize(async()=>{
      const {account_id}=wechatDraftCommands[method].parse(raw);
      this.activeScope(account_id);
      const writer=await this.accountService(account_id);
      const access:DeliveryAccess=(id,purpose,provider)=>this.library.canDeliverArticle(account_id,id,purpose,provider);
      return this.wechatDrafts.command(method,raw,{writer,
        cover:id=>this.visuals.wechatCover(account_id,writer.getArticle(id)),
        proof:req=>this.deliveries.pendingOutput(req,writer,access,signal),
        checkRights:async id=>{
          if (!await access(id,'local') || !await access(id,'deliver') || !await access(id,'visual')) throw Error('稿件或配图缺少交付授权');
          await this.checkDraftEvidenceUse(account_id,writer,id,'deliver');
          await this.checkDraftEvidenceUse(account_id,writer,id,'visual');
        },
      },signal).catch(error=>{
        if (error instanceof WeChatApiError) throw Error([error.message,error.hint].filter(Boolean).join(' '));
        throw error;
      });
    });
  }
  async calendar(method: keyof typeof calendarCommands, raw: unknown) {
    return this.serialize(async () => {
      if (method === 'calendar/read') {
        const {account_id} = calendarCommands[method].parse(raw);
        this.activeScope(account_id);
        return this.calendars.read(account_id);
      }
      if (method === 'calendar/save') {
        const input = calendarCommands[method].parse(raw);
        this.activeScope(input.account_id);
        const book = await this.calendars.read(input.account_id,input.revision);
        return this.calendars.save(book,input.id,input.fields,await this.strategies.read(input.account_id));
      }
      const input = calendarCommands[method].parse(raw);
      this.activeScope(input.account_id);
      const book = await this.calendars.read(input.account_id,input.revision);
      const plan = (await this.plans.read(input.account_id)).current;
      return this.calendars.sync(book,plan,input.planId,input.planRevision,method==='calendar/import');
    });
  }
  async launch(method: keyof typeof launchCommands, raw: unknown, signal: AbortSignal) {
    if (method === 'launch/generate') {
      const input = launchCommands[method].parse(raw);
      const context = () =>
        this.serialize(async () => {
          this.activeScope(input.account_id);
          checkPlanRevision(await this.plans.read(input.account_id), input.revision);
          const strategy = await this.strategies.read(input.account_id);
          checkStrategy(strategy, input.strategyRevision);
          return strategy;
        });
      const strategy = await context();
      const service = await this.resolve(input.account_id, 'article/get');
      const plan = await service.generatePlan(input, strategy, signal);
      await context();
      return plan;
    }
    return this.serialize(async () => {
      if (method === 'launch/read') {
        const { account_id } = launchCommands[method].parse(raw);
        this.activeScope(account_id);
        return this.plans.read(account_id);
      }
      if (method === 'launch/save') {
        const input = launchCommands[method].parse(raw);
        this.activeScope(input.account_id);
        const strategy = await this.strategies.read(input.account_id);
        checkStrategy(strategy, input.strategyRevision);
        return this.plans.save(input.account_id, input.revision, strategy, input.plan);
      }
      const input = launchCommands[method].parse(raw);
      this.activeScope(input.account_id);
      const strategy = await this.strategies.read(input.account_id);
      return this.plans.transition(
        input.account_id,
        input.revision,
        method === 'launch/confirm' ? 'confirmed' : 'archived',
        strategy,
      );
    });
  }
  private serialize<T>(write:()=>Promise<T>){
    const result = this.tail.then(write);
    this.tail = result.catch(() => undefined);
    return result;
  }
  assertAccess(id: string | null, method: string, articleId?: string, ticket?: string) {
    // A tab may finish saving an already-open draft after another tab switches.
    // Its ticket binds both the original scope and the existing article.
    if (id && this.profile(id).status !== 'active') throw new Error('账号已归档');
    if (method === 'article/save' && ticket !== undefined) {
      if (!articleId || this.editTickets.get(id)?.get(articleId) !== ticket)
        throw new Error('编辑凭据已失效，请重新打开文章');
    } else {
      this.assertCurrent(id);
    }
    if (!id) return;
    if (!allowed.has(method))
      throw new Error('此操作仅在原工作区开放。当前账号尚未独立绑定发布授权或排期。');
  }
  async resolve(
    id: string | null,
    method: string,
    articleId?: string,
    ticket?: string,
  ): Promise<WeWriteService> {
    this.assertAccess(id, method, articleId, ticket);
    if (!id) return this.workspace;
    const service = await this.accountService(id);
    this.assertAccess(id, method, articleId, ticket);
    return service;
  }
  private async accountService(id:string) {
    let scope = this.scopes.get(id);
    if (!scope) {
      scope = this.openScope(id);
      this.scopes.set(id, scope);
      void scope.catch(() => {
        this.scopes.delete(id);
      });
    }
    return scope;
  }
  private async openScope(id: string) {
    const sharedModels = () => {
      const { llmDefault, imageProviders, defaultImageSize, hotspotAggregatorUrl } = this.workspace.settings;
      return { llmDefault, imageProviders, defaultImageSize, hotspotAggregatorUrl };
    };
    const modelRef = (ref: string) =>
      ref !== CREDENTIAL_REFS.wechatSecret &&
      (this.workspace.settings.imageProviders.some((p) => p.credentialRef === ref) ||
        STUDIO_IMAGE_PROVIDERS.some((p) => CREDENTIAL_REFS.image(p) === ref));
    const credentials = this.deps.credentials;
    const readonly = async () => {
      throw new Error('账号发布授权尚未绑定');
    };
    const domain = await this.domains.open({ ...domainSpec, name: 'dsh_' + id });
    try {
      return await WeWriteService.open({
        ...this.deps,
        domain,
        accountId: id,
        assertRunAccountActive: () => { if (this.profile(id).status !== 'active') throw Error('账号已归档'); },
        withActiveRunAccount: action => this.withRunningArticle(id, action),
        sharedModels,
        layoutTheme: () => {
          const saved = this.registry.table('layout_defaults').get(id);
          return isAvailableLayoutTheme(saved) ? saved : DEFAULT_LAYOUT_THEME;
        },
        modelActivity: this.workspace.modelActivity,
        observeUsage: this.usageObserver(id),
        credentials: {
          resolve: (ref, target) => (modelRef(ref) ? credentials.resolve(ref, target) : undefined),
          describe: (ref) =>
            modelRef(ref) ? credentials.describe(ref) : { configured: false, writable: false },
          set: readonly,
          unset: readonly,
        },
      });
    } catch (error) {
      await domain.close();
      throw error;
    }
  }
  sectorReview(method:keyof typeof sectorReviewCommands,raw:unknown,signal:AbortSignal){
    return this.sector.review(method,raw,async(account,id,title,angle,medical)=>{
      const cards=await this.library.topic('topic/list',{account_id:account},signal) as {items:{id:string}[]};
      if(cards.items.some(card=>card.id===id))return {id,existing:true};
      const fields={title,angle,origin:'editor',readers:'',format:'',columnId:'',medical:medical||medicalTrack.test(this.profile(account).track)};
      await this.library.topic('topic/save',{account_id:account,id,revision:0,fields,refs:[]},signal);
      return {id,existing:false};
    });
  }
  hotspotResearch(method: HotspotResearchCommand, raw: unknown, signal?: AbortSignal) {
    return this.hotspotResearchService.dispatch(method, raw, signal);
  }
  strategyAssistantCommand(method: StrategyAssistantCommand, raw: unknown) {
    return this.strategyAssistant.dispatch(method, raw);
  }
  async dispose() {
    await this.dailyProduction.close();
    await this.tail;
    await this.wechatDrafts.close();
    await Promise.allSettled([...this.scopes.values()].map(async (s) => (await s).dispose()));
    await this.strategies.close();
    await this.plans.close();
    await this.calendars.close();
    await this.titleLab.close();
    await this.workflow.close();
    await this.visuals.close();
    await this.last30days.close();
    await this.distribution.close();
    await this.sector.close();
    await this.hotspotResearchService.close();
    await this.strategyAssistant.close();
    await this.library.close();
    await this.deliveries.close();
    await this.skills.close();
    await this.usage.close();
    await this.registry.close();
  }
}
