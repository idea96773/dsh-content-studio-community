import { dailyCommands, type DailyMethod } from '../shared/daily-production';
/**
 * RPC 适配层（架构 §3：薄，只做 payload 校验 + 转发 service + 响应形状复核）。
 * 通道 authority=loopback（F13：控制无人值守写面的通道仅本机回环）。
 */

import { RPC_AUTHORITY, RPC_CHANNEL, rpcContract, type RunParams, type RpcEndpoint } from '../shared/contract';
import { v3Commands, type V3Command } from '../shared/v3-workflow';
import { v3VisualCommands, type V3VisualCommand } from '../shared/v3-visuals';
import { last30DaysCommands, type Last30DaysCommand } from '../shared/last30days';
import { v3DistributionCommands, type V3DistributionCommand } from '../shared/v3-distribution';
import { redactLogText } from './redaction';
import { renderArticleImages } from './article-images';
import { renderHealth } from '../render/render-health';
import type { ConnectionRpcService, ConnectionService, HostLogger } from './platform';
import { accountCommands, AccountDirectory, ScopedRequest, type AccountCommand } from '../shared/accounts';
import type { StudioAccounts } from './accounts';
import { launchCommands } from '../shared/launch-plan';
import { calendarCommands } from '../shared/editorial-calendar';
import { titleCommands } from '../shared/title-lab';
import { deliveryCommands } from '../shared/delivery';
import { wechatDraftCommands, type WechatDraftMethod } from '../shared/wechat-draft';
import { skillCommands } from '../shared/studio-skills';
import { topicCommands } from '../shared/topic-center';
import { writingCommands } from '../shared/writing-brief';
import { scopedArticleRpc, scopedSelectionGenerate } from './scoped-article-rpc';
import { generateRewrite, rewriteDecision } from '../shared/article-rewrite';
import { peerCommands } from '../shared/peer-research';
import { libraryCommands } from '../shared/library';
import { sharedSettingsCommands, type SharedSettingsCommand } from '../shared/shared-settings';
import {sectorReviewCommands} from '../shared/sector-research';
import {sectorSearchCommands} from '../shared/sector-results';
import {profileCommands} from '../shared/sector-profile';
import { sectorAuthCommands } from '../shared/sector-discovery';
import { hotspotResearchCommands, type HotspotResearchCommand } from '../shared/hotspot-research';
import { strategyAssistantCommands, type StrategyAssistantCommand } from '../shared/strategy-assistant';
import type { WeWriteService } from './service';

type ContractEntry = { readonly request: { safeParse(input: unknown): { success: boolean; data?: unknown; error?: { issues: { path: (string | number)[]; message: string }[] } } }; readonly response: { safeParse(input: unknown): { success: boolean; data?: unknown; error?: { issues: { path: (string | number)[]; message: string }[] } } } };

/** dispatch 的宽松 payload 面（request schema 已校验，这里只取字段）。 */
interface RpcPayload {
  readonly id?: string;
  readonly creationKey?:string;
  readonly expectedUpdatedAt?: string;
  readonly deletedAt?: string;
  readonly editSession?: string;
  readonly number?: number;
  readonly runId?: string;
  readonly callId?: string;
  readonly articleId?: string;
  readonly enabled?: boolean;
  readonly limit?: number;
  readonly rank?: number;
  readonly url?: string;
  readonly ref?: string;
  readonly expectedBase?: string;
  readonly value?: string;
  readonly params?: RunParams;
  readonly slug?: string;
  readonly title?: string;
  readonly digest?: string;
  readonly markdown?: string;
  readonly text?: string;
  readonly instruction?: string;
  readonly action?: string;
  readonly theme?: string;
  readonly name?: string;
  readonly rrule?: string;
  readonly timeZone?: string;
  /** 上传封面（image/bindCover）：base64 载荷与 mime。 */
  readonly base64?: string;
  readonly mime?: string;
}

async function dispatch(service: WeWriteService, endpoint: RpcEndpoint, payload: RpcPayload, strictExisting=false, signal?: AbortSignal): Promise<unknown> {
  switch (endpoint) {
    case 'snapshot':
      return service.snapshot();
    case 'hotspots/fetch':
      return service.fetchHotspots(payload.limit ?? 20);
    case 'hotspots/digestItem':
      return service.digestHotspotItem({
        rank: Number(payload.rank),
        title: String(payload.title),
        url: String(payload.url),
      });
    case 'article/list':
      return service.listArticles();
    case 'article/get':
      return service.getArticle(String(payload.id));
    case 'article/history':
      return service.articleHistory(String(payload.id));
    case 'article/restore':
      return service.restoreArticle(String(payload.id), Number(payload.number), String(payload.expectedUpdatedAt));
    case 'article/save':
      return service.saveArticle({
        ...(payload.creationKey ? {creationKey:payload.creationKey} : {}),
        ...(payload.id ? { id: payload.id } : {}),
        expectedUpdatedAt: payload.expectedUpdatedAt,
        editSession: payload.editSession,
        slug: String(payload.slug),
        title: String(payload.title),
        digest: String(payload.digest),
        markdown: String(payload.markdown),
        theme: String(payload.theme),
      },strictExisting);
    case 'article/delete':
      return service.deleteArticle(String(payload.id), payload.expectedUpdatedAt);
    case 'article/recover':
      return service.recoverArticle(String(payload.id), String(payload.deletedAt));
    case 'article/preview': {
      const id = payload.articleId ?? payload.id;
      const article = id ? service.getArticle(id) : undefined;
      const layout = { ...article?.layout, markdown: payload.markdown ?? article?.markdown ?? '',
        theme: payload.theme ?? article?.theme, title: payload.title ?? article?.title, digest: payload.digest ?? article?.digest };
      const proof = await renderArticleImages(layout, { generated: id ? service.articleBodyImages(id) : undefined });
      return { ...proof, metrics: renderHealth(proof.html) };
    }
    case 'article/rewrite':
      if (payload.action === 'generate') {
        const input = generateRewrite.parse(payload);
        const result = await service.rewriteText(service.selectionRewrites.source(input), signal);
        return service.selectionRewrites.saveCandidate(input, result.text, signal);
      }
      if (payload.action === 'history') return service.selectionRewrites.history(String(payload.articleId));
      if (payload.action) return service.selectionRewrites.decide(rewriteDecision.parse(payload));
      return service.rewriteText({
        text: String(payload.text),
        instruction: String(payload.instruction),
        ...(payload.title !== undefined ? { title: String(payload.title) } : {}),
      });
    case 'run/start':
      return service.startRun({
        trigger: 'manual',
        params: payload.params as RunParams,
        ...(payload.articleId ? { articleId: payload.articleId } : {}),
      });
    case 'run/cancel':
      return service.cancelRun(String(payload.runId));
    case 'run/detail':
      // runId/callId 二选一（M2 运行卡 callId 兜底链）；request schema 已保证其一非空
      return service.runDetail(payload.runId ? { runId: String(payload.runId) } : { callId: String(payload.callId) });
    case 'schedule/save':
      return service.saveSchedule({
        ...(payload.id ? { id: payload.id } : {}),
        name: String(payload.name),
        rrule: String(payload.rrule),
        timeZone: String(payload.timeZone),
        params: payload.params as RunParams,
        enabled: Boolean(payload.enabled),
      });
    case 'schedule/delete':
      return service.deleteSchedule(String(payload.id));
    case 'schedule/toggle':
      return service.toggleSchedule(String(payload.id), Boolean(payload.enabled));
    case 'schedule/runNow':
      return service.runScheduleNow(String(payload.id));
    case 'config/get':
      return service.getConfig();
    case 'config/set':
      return service.setConfig(payload as unknown as Record<string, unknown>);
    case 'credentials/set':
      return service.setCredential(String(payload.ref), String(payload.value), typeof payload.expectedBase === 'string' ? payload.expectedBase : undefined);
    case 'credentials/describe':
      return service.describeCredentials();
    case 'llm/options':
      return service.listLlmOptions();
    case 'wechat/pushDraft':
      return service.pushArticleDraft(String(payload.articleId));
    case 'wechat/pushEvents':
      return service.listPushEvents({
        ...(payload.limit ? { limit: Number(payload.limit) } : {}),
        ...(payload.articleId ? { articleId: String(payload.articleId) } : {}),
      });
    case 'wechat/diagnose':
      return service.diagnoseWeChat();
    case 'image/generateCover':
      return service.generateCover(String(payload.articleId));
    case 'image/bindCover':
      return service.bindCover({
        articleId: String(payload.articleId),
        base64: String(payload.base64),
        mime: String(payload.mime),
      });
    case 'image/coverPreview':
      return service.coverPreview(String(payload.articleId));
    default:
      throw new Error(`未知端点：${endpoint satisfies never}`);
  }
}

/**
 * 平台契约（P0，2026-08-20 QA 实测确诊）：DSH 宿主 dsh-client-connection 的
 * rpcResultSchema 对 result 做联合校验，error.code 必须落在宿主 rpcErrorSchema 的
 * code 枚举内，且**每个分支都必填 details 字段**（枚举清单从宿主包实测核对：
 * ~/.dsh/profiles/node_modules/@deepseek-ai/dsh-client-connection/lib/client.js 的
 * rpcErrorSchema discriminatedUnion，共 39 个——bad-request / cancelled /
 * session-not-found / model-unavailable / session-conflict / invalid-time-zone /
 * workspace-attach-failed / workspace-not-found / workspace-invalid-path /
 * workspace-name-conflict / workspace-move-invalid / directory-unreadable /
 * directory-exists / directory-create-failed / directory-picker-unavailable /
 * agent-preset-read-only / agent-preset-locked / agent-preset-conflict /
 * agent-preset-not-found / agent-preset-invalid / agent-busy / attachment-error /
 * queue-item-not-found / steer-unavailable / command-error / unknown-command /
 * settings-rejected / settings-conflict / credential-rejected /
 * model-discovery-failed / title-invalid / fork-unavailable /
 * subagent-parent-unavailable / subagent-not-found / subagent-catalog-diagnostic /
 * subagent-not-resumable / subagent-unauthorized / subagent-delivery-unavailable /
 * internal）。
 * 除 internal / cancelled / command-error / unknown-command 四个 details:object({})
 * 分支外，其余分支的 details 都带必填结构化字段（如 bad-request 要 {issues:[]}、
 * session-not-found 要 {sessionId}），插件侧无法恒满足。插件自有码
 * （PI_AI_ERROR / digest-timeout / llm-not-configured / …）不在枚举内 → 宿主整包
 * 拒收，zod invalid_union 全文（~1.7KB）直接泄漏成用户看到的错误消息
 * （tests/e2e/artifacts/qa-digest/qa-digest-report.json item-01）。
 * 收敛策略：信封 code 统一 'internal' + details:{}（恒过校验），真实 code 以
 * '[code] ' 前缀保留进 message——客户端按 message 展示，前端按前缀映射错误文案。
 */
/** 宿主枚举内且 details 形状插件恒能满足的 code（details: object({}) 分支）。 */
const HOST_RPC_ERROR_CODE = 'internal';

/** 插件错误 → 宿主白名单错误信封：code 收敛 internal，真实 code 进 message 前缀。 */
function toHostRpcErrorEnvelope(
  error: unknown,
  secrets: readonly string[],
): { ok: false; error: { code: typeof HOST_RPC_ERROR_CODE; message: string; details: Record<string, never> } } {
  const rawCode = typeof (error as { code?: unknown })?.code === 'string' && (error as { code?: unknown }).code
    ? (error as { code: string }).code
    : 'rpc-failed';
  const safe = redactLogText(error instanceof Error ? error.message : String(error), secrets);
  const message = safe.length > 500 ? `${safe.slice(0, 500)}…` : safe;
  return {
    ok: false,
    error: {
      code: HOST_RPC_ERROR_CODE,
      message: rawCode === HOST_RPC_ERROR_CODE ? message : `[${redactLogText(rawCode, secrets)}] ${message}`,
      details: {},
    },
  };
}

/**
 * 取 RPC 注册面。0.2.2 回归：`connection.rpc.handle` 内部以服务自身 ctx 调
 * `register(owner, …)`，其 effect 内 `owner.webServer` 解析失败（cordis inject 检查）
 * → 外部插件注册恒抛 "cannot get property webServer without inject"，路由没挂上，
 * 面板全部 RPC 405（E2E G01 实拍；dsh-automation 同样报错）。`register` 的 owner
 * 形参可显式传本插件 ctx（inject 已含 webServer），故优先走它；旧宿主无此方法时
 * 退回 `rpc.handle`（其行为与旧版一致）。
 */
export function resolveRpcRegistrar(
  connection: ConnectionService | undefined,
  owner: unknown,
): ConnectionRpcService | undefined {
  if (!connection) return undefined;
  const { register } = connection;
  if (typeof register === 'function') {
    return { handle: (channel, handler) => register.call(connection, owner, channel, handler) };
  }
  return connection.rpc;
}

/** 注册 loopback 通道；rpc 服务缺失时降级为 no-op + 警告（架构 §9.1）。 */
export function registerWewriteRpc(
  rpc: ConnectionRpcService | undefined,
  service: WeWriteService,
  logger?: HostLogger,
  accounts?: StudioAccounts,
): Promise<() => void> {
  if (!rpc) {
    logger?.warn('dsh-wewrite: connection.rpc 服务缺失，Web 面板不可用（Agent 工具仍可用）');
    return Promise.resolve(() => undefined);
  }

  const registered = rpc.handle(
    RPC_CHANNEL,
    async (endpoint: string, payload: unknown, signal: AbortSignal) => {
      const credentialInput = endpoint === 'accounts/call' ? (payload as {method?: string; payload?: unknown}) : {method: endpoint, payload};
      const credentialValue = (credentialInput?.payload as {value?: unknown} | null)?.value;
      const sharedApiKey = endpoint === 'settings/shared/setImageKey' ? (payload as {apiKey?: unknown} | null)?.apiKey : undefined;
      const secrets = [
        ...(endpoint==='wechatDraft/configure' && typeof (payload as {secret?:unknown})?.secret==='string' ? [(payload as {secret:string}).secret] : []),
        ...(credentialInput?.method === 'credentials/set' && typeof credentialValue === 'string' ? [credentialValue] : []),
        ...(typeof sharedApiKey === 'string' ? [sharedApiKey] : []),
      ];
      let target = service;
      let scope: string | null = null;
      let ticket:string|undefined;
      const scoped=endpoint==='accounts/call' && !!accounts;
      try {
        if (accounts && Object.hasOwn(wechatDraftCommands,endpoint))
          return {ok:true as const,value:await accounts.wechatDraft(endpoint as WechatDraftMethod,payload,signal)};
        if (accounts && endpoint==='articles/progressSummary')return {ok:true as const,value:await accounts.progressSummary(payload,signal)};
        if (accounts && Object.hasOwn(v3Commands, endpoint))
          return {ok:true as const,value:await accounts.workflow.dispatch(endpoint as V3Command,payload,signal)};
        if (accounts && Object.hasOwn(v3VisualCommands, endpoint)) {
          const command = endpoint as V3VisualCommand;
          const {account_id} = v3VisualCommands[command].parse(payload);
          return {ok:true as const,value:await accounts.workflow.withMethods(account_id,
            () => accounts.visuals.dispatch(command,payload,signal))};
        }
        if (accounts && Object.hasOwn(last30DaysCommands, endpoint))
          return {ok:true as const,value:await accounts.last30days.dispatch(endpoint as Last30DaysCommand,payload,signal)};
        if (accounts && Object.hasOwn(v3DistributionCommands, endpoint))
          return {ok:true as const,value:await accounts.distribution.dispatch(endpoint as V3DistributionCommand,payload,signal)};
        if (accounts && Object.hasOwn(launchCommands, endpoint)) {
          return { ok: true as const, value: await accounts.launch(endpoint as keyof typeof launchCommands, payload, signal) };
        }
        if (accounts && Object.hasOwn(titleCommands, endpoint)) {
          return { ok: true as const, value: await accounts.titleLab.dispatch(endpoint as keyof typeof titleCommands, payload, signal) };
        }
        if (accounts && Object.hasOwn(dailyCommands, endpoint))
          return { ok: true as const, value: await accounts.daily(endpoint as DailyMethod,payload) };
        if (accounts && Object.hasOwn(writingCommands, endpoint))
          return { ok: true as const, value: await accounts.library.brief(endpoint as keyof typeof writingCommands, payload, signal) };
        if (accounts && Object.hasOwn(sharedSettingsCommands, endpoint)) {
          return { ok: true as const, value: await accounts.sharedSettings(endpoint as SharedSettingsCommand, payload, signal) };
        }
        if(accounts && Object.hasOwn(sectorReviewCommands,endpoint))
          return {ok:true as const,value:await accounts.sectorReview(endpoint as keyof typeof sectorReviewCommands,payload,signal)};
        if(accounts && Object.hasOwn(sectorSearchCommands,endpoint))
          return {ok:true as const,value:await accounts.sector.search(endpoint as keyof typeof sectorSearchCommands,payload)};
        if(accounts && Object.hasOwn(profileCommands,endpoint))
          return {ok:true as const,value:await accounts.sector.profile(endpoint as keyof typeof profileCommands,payload)};
        if (accounts && Object.hasOwn(sectorAuthCommands, endpoint)) {
          try {return {ok:true as const,value:await accounts.sector.auth(endpoint as keyof typeof sectorAuthCommands,payload)};}
          catch(e){if(endpoint==='sector/key')throw Error('知乎密钥未保存，请检查当前账号、输入格式与额度对账状态');throw e;}
        }
        if (accounts && Object.hasOwn(hotspotResearchCommands, endpoint)) {
          return { ok: true as const, value: await accounts.hotspotResearch(endpoint as HotspotResearchCommand, payload, signal) };
        }
        if (accounts && Object.hasOwn(strategyAssistantCommands, endpoint)) {
          return { ok: true as const, value: await accounts.strategyAssistantCommand(endpoint as StrategyAssistantCommand, payload) };
        }
        if (accounts && endpoint === 'models/usage') return {ok:true as const,value:await accounts.usageReport(payload)};
        if(accounts && endpoint==='visual/generateArt')return {ok:true as const,value:await accounts.visualArt(payload,signal)};
        if (accounts && Object.hasOwn(skillCommands, endpoint))
          return {ok:true as const,value:await accounts.skill(endpoint as keyof typeof skillCommands,payload)};
        if (accounts && Object.hasOwn(deliveryCommands, endpoint))
          return {ok:true as const,value:await accounts.delivery(endpoint as keyof typeof deliveryCommands,payload,signal)};
        if (accounts && Object.hasOwn(topicCommands, endpoint)) {
          return { ok: true as const, value: await accounts.library.topic(endpoint as keyof typeof topicCommands, payload, signal) };
        }
        if (accounts && Object.hasOwn(peerCommands, endpoint)) {
          return { ok: true as const, value: await accounts.library.peer(endpoint as keyof typeof peerCommands, payload, signal) };
        }
        if (accounts && Object.hasOwn(libraryCommands, endpoint)) {
          return { ok: true as const, value: await accounts.library.dispatch(endpoint as keyof typeof libraryCommands, payload, signal) };
        }
        if (accounts && Object.hasOwn(calendarCommands, endpoint)) {
          return { ok: true as const, value: await accounts.calendar(endpoint as keyof typeof calendarCommands, payload) };
        }
        if (accounts && ['strategy/read', 'strategy/save', 'strategy/status'].includes(endpoint)) {
          return { ok: true as const, value: await accounts.strategy(endpoint, payload) };
        }
        if (accounts && Object.hasOwn(accountCommands, endpoint)) {
          const directory = await accounts.command(endpoint as AccountCommand, payload ?? {});
          return {ok:true as const, value:AccountDirectory.parse(directory)};
        }
        if (accounts && endpoint === 'accounts/call') {
          const request = ScopedRequest.parse(payload);
          scope = request.account_id;ticket=request.editTicket;
          const articleId=(request.payload as {id?:string} | null)?.id;
          target = await accounts.resolve(scope, request.method, articleId, request.editTicket);
          endpoint = request.method;
          payload = request.payload;
        }
        if(scoped)accounts?.assertAccess(scope,endpoint,(payload as RpcPayload | null)?.id,ticket);
        else if(accounts?.current) throw new Error('此旧入口仅在原工作区可用，请先在工作台切回原工作区。');
      } catch (error) { return toHostRpcErrorEnvelope(error, secrets); }
      const entry = Object.hasOwn(rpcContract, endpoint) && (rpcContract as Record<string, ContractEntry | undefined>)[endpoint];
      if (!entry) throw new Error(redactLogText(`未知端点：${endpoint}`));
      const parsedRequest = entry.request.safeParse(payload ?? {});
      if (!parsedRequest.success || parsedRequest.data === undefined) {
        const issues = parsedRequest.error?.issues ?? [];
        throw new Error(redactLogText(`请求校验失败（${endpoint}）：${issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`, secrets));
      }
      // 平台 RPC 信封契约（dsh-automation 真身）：handler 返回 {ok:true,value} /
      // {ok:false,error:{code,message}}——裸值会在客户端 result 联合校验处炸（2026-08-19 实测）。
      try {
        const input = parsedRequest.data as RpcPayload;
        if (accounts && endpoint === 'run/start' && input.articleId) target.getArticle(input.articleId);
        const call = () => dispatch(target,endpoint as RpcEndpoint,input,!!accounts,signal);
        let result;
        if (accounts && (endpoint === 'article/delete' || endpoint === 'article/recover')) {
          result = await accounts.changeArticleDeletion(scope, endpoint, input.id!,
            endpoint === 'article/delete' ? input.expectedUpdatedAt : input.deletedAt);
        } else if (accounts && endpoint === 'article/rewrite' && input.action === 'generate') {
          result = await scopedSelectionGenerate(accounts, target, scope, input, signal);
        } else if (accounts && !scope && endpoint === 'article/rewrite' && input.action) {
          result = await accounts.withArticleAccess(null, endpoint, input.articleId, undefined, call);
        } else if (accounts && !scope && endpoint === 'article/save') {
          result = await accounts.withArticleAccess(null, endpoint, input.id, ticket, call);
        } else {
          result = accounts && scope ? await scopedArticleRpc(accounts,target,scope,endpoint,input,ticket,call) : await call();
        }
        if (!scope && ['article/get', 'article/save', 'article/restore', 'article/recover'].includes(endpoint)) {
          const article = result as ReturnType<WeWriteService['getArticle']>;
          const {imageAssets, imageSummary} = await renderArticleImages(article, {generated: target.articleBodyImages(article.id), metadataOnly: true});
          result = {...article, imageAssets, imageSummary};
        }
        const checked = entry.response.safeParse(result);
        if (!checked.success || checked.data === undefined) {
          const issues = checked.error?.issues ?? [];
          throw new Error(`响应形状漂移（${endpoint}）：${issues[0] ? `${issues[0].path.join('.')}: ${issues[0].message}` : '未知问题'}`);
        }
        const value = scoped ? { data: checked.data, ...(endpoint==='article/get' && input.id ? {editTicket:accounts!.ticket(scope,input.id,target)} : {}) } : checked.data;
        return { ok: true as const, value };
      } catch (error) {
        return toHostRpcErrorEnvelope(error, secrets);
      }
    },
    { authority: RPC_AUTHORITY },
  );
  if (typeof registered === 'function') return Promise.resolve(registered);
  return registered.then((dispose) => dispose ?? (() => undefined));
}
