/**
 * 统一共享设置宿主服务（V0.1.1 / V1.1 设置中心优化）：
 * 仅允许安全读写共享模型、Agent 工具开关与热点聚合源配置，
 * 严禁越权读取或修改公众号 AppID/AppSecret 等账号级发布凭据。
 * 不依赖固定端口、绝对路径或特定 DSH_HOME，完整兼容独立与原生 Harness 安装。
 */

import { imageTarget } from './credential-registry';
import { checkImageDecoder, LocalImageError } from './providers/image-response';
import { CREDENTIAL_REFS, STUDIO_IMAGE_PROVIDERS, DEFAULT_PROVIDER_MODELS } from '../shared/image-provider-ids';
import {
  IMAGE_PROVIDER_META,
  sharedSettingsCommands,
  TEXT_MODEL_ERROR_LABELS,
  type HarnessAuthStatus,
  type ImageProviderTestCheck,
  type ImageProviderTestResult,
  type SharedLlmProviderInfo,
  type SharedSettingsCommand,
  type SharedSettingsView,
  type TextModelErrorCategory,
  type TextModelTestResult,
} from '../shared/shared-settings';
import { credentialBase, outboundUrl, OutboundPolicyError } from './outbound-address';
import { publicFetch, readBoundedBytes } from './outbound-http';
import { streamLlmText, type PipelineLlm } from './pipeline/llm';
import {
  unwrapCredential,
  type CredentialsService,
  type DeepSeekAccountService,
  type LlmService,
} from './platform';
import { redactLogText, truncateMessage } from './redaction';
import type { WeWriteService } from './service';
import { WewriteServiceError } from './service-errors';

export interface SharedSettingsDeps {
  readonly workspace: WeWriteService;
  readonly credentials: CredentialsService;
  readonly llm: LlmService;
  readonly deepseekAccount?: DeepSeekAccountService;
  readonly fetchImpl?: typeof fetch;
  readonly assertWritableScope: (accountId: string | null) => void;
  readonly currentAccount: () => string | null;
  readonly now?: () => Date;
}

export function classifyTextModelError(
  rawCode: string | undefined,
  rawMessage: string,
  authStatus: HarnessAuthStatus['status'],
): { category: TextModelErrorCategory; detail: string } {
  const code = (rawCode ?? '').toUpperCase();
  const safeMsg = truncateMessage(redactLogText(rawMessage || '未知错误'));
  const upper = `${code} ${safeMsg}`.toUpperCase();

  if (
    code === 'ACCOUNT_SIGN_IN_REQUIRED' ||
    code === 'ACCOUNT_TOKEN_INVALID' ||
    upper.includes('SIGN IN TO DEEPSEEK') ||
    upper.includes('ACCOUNT_SIGN_IN') ||
    (authStatus === 'signed-out' && upper.includes('ACCOUNT'))
  ) {
    return {
      category: 'not-signed-in',
      detail: `当前 Harness 尚未登录 DeepSeek 账号或登录授权已失效（${safeMsg}）。请在 Harness 主界面重新登录后重试。`,
    };
  }
  if (
    code === 'ACCOUNT_QUOTA_EXCEEDED' ||
    code === 'QUOTA_EXCEEDED' ||
    upper.includes('QUOTA') ||
    upper.includes('INSUFFICIENT_BALANCE') ||
    upper.includes('INSUFFICIENT BALANCE') ||
    upper.includes('PAYMENT REQUIRED') ||
    /\b402\b/.test(upper)
  ) {
    return {
      category: 'quota-exceeded',
      detail: `账号或 API 额度不足（${safeMsg}）。请检查 DeepSeek 账户余额或对应供应商配额后重试。`,
    };
  }
  if (
    code === 'MISSING_CREDENTIAL' ||
    code === 'AUTH' ||
    upper.includes('NO API KEY') ||
    upper.includes('API KEY') ||
    upper.includes('UNAUTHORIZED') ||
    /\b401\b/.test(upper)
  ) {
    return {
      category: 'missing-credential',
      detail: `该供应商缺少有效凭据或 API Key 鉴权失败（${safeMsg}）。请在 Harness 原生「模型服务」核对密钥后刷新重试。`,
    };
  }
  if (
    code === 'MODEL_NOT_FOUND' ||
    code === 'FORBIDDEN' ||
    upper.includes('NOT FOUND') ||
    upper.includes('DOES NOT EXIST') ||
    upper.includes('PERMISSION') ||
    upper.includes('ACCESS DENIED') ||
    /\b403\b/.test(upper) ||
    /\b404\b/.test(upper)
  ) {
    return {
      category: 'model-forbidden',
      detail: `当前账号或凭据无权访问所选模型，或模型 ID 不存在（${safeMsg}）。请刷新供应商目录后更换可用模型。`,
    };
  }
  if (
    code === 'NO_ADAPTER' ||
    code === 'LLM-UNAVAILABLE' ||
    upper.includes('NO_ADAPTER') ||
    upper.includes('LLM-UNAVAILABLE') ||
    upper.includes('宿主 LLM')
  ) {
    return {
      category: 'host-error',
      detail: `宿主未注册该供应商适配器或模型服务不可用（${safeMsg}）。请刷新供应商列表或检查 Harness 插件状态。`,
    };
  }
  if (
    upper.includes('TIMEOUT') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('ECONNREFUSED') ||
    upper.includes('ECONNRESET') ||
    upper.includes('ENOTFOUND') ||
    upper.includes('FETCH FAILED') ||
    upper.includes('NETWORK')
  ) {
    return {
      category: 'network-error',
      detail: `连接模型服务超时或网络受阻（${safeMsg}）。请检查网络连接或代理环境后重试。`,
    };
  }
  return {
    category: 'unknown',
    detail: `模型调用返回异常：${safeMsg}`,
  };
}

export class SharedSettingsService {
  private lastTextTestRecord: { readonly key: string; readonly result: TextModelTestResult } | null = null;
  private readonly lastImageQueryMap = new Map<string, ImageProviderTestResult>();
  private readonly pendingImageChecks = new Map<string, symbol>();

  constructor(private readonly deps: SharedSettingsDeps) {}

  private nowIso() {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  private async readHarnessAuth(): Promise<HarnessAuthStatus> {
    const svc = this.deps.deepseekAccount;
    if (!svc || typeof svc.getState !== 'function') {
      return {
        status: 'unknown',
        source: 'unavailable',
        detail: '当前宿主未暴露账号登录状态接口，请以已发现的文本供应商列表与实际连接测试为准。',
      };
    }
    try {
      const state = await Promise.resolve(svc.getState());
      if (!state) {
        return {
          status: 'unknown',
          source: 'unavailable',
          detail: '当前宿主未暴露账号登录状态接口，请以已发现的文本供应商列表与实际连接测试为准。',
        };
      }
      if (state.status === 'credential-stored') {
        return {
          status: 'signed-in',
          source: 'deepseek-account',
          detail: '已检测到 Harness DeepSeek 账号登录授权（登录不等于已配置默认模型，仍需确认保存并通过测试）。',
        };
      }
      if (state?.status === 'signed-out') {
        return {
          status: 'signed-out',
          source: 'deepseek-account',
          detail: '当前 Harness 尚未登录 DeepSeek 账号；可前往原生设置登录，或配置第三方文本供应商 API Key。',
        };
      }
      return {
        status: 'unknown',
        source: 'deepseek-account',
        detail: '无法确定当前账号登录状态，请点击「刷新供应商」查看实际可用模型。',
      };
    } catch {
      return {
        status: 'unknown',
        source: 'unavailable',
        detail: '读取宿主登录状态失败，不影响下方已注册文本供应商的正常选择与测试。',
      };
    }
  }

  async dispatch(method: SharedSettingsCommand, raw: unknown, signal?: AbortSignal): Promise<unknown> {
    switch (method) {
      case 'settings/shared/read': {
        const input = sharedSettingsCommands[method].parse(raw ?? {});
        const scope = input.account_id === undefined ? this.deps.currentAccount() : input.account_id;
        if (scope !== this.deps.currentAccount()) throw Error('当前账号已切换，请重新读取设置');
        const view = await this.read(scope);
        if (scope !== this.deps.currentAccount()) throw Error('当前账号已切换，请重新读取设置');
        return view;
      }
      case 'settings/shared/save': {
        const input = sharedSettingsCommands[method].parse(raw ?? {});
        const scope = input.account_id === undefined ? this.deps.currentAccount() : input.account_id;
        this.deps.assertWritableScope(scope);
        return this.save(scope, input);
      }
      case 'settings/shared/setImageKey': {
        const input = sharedSettingsCommands[method].parse(raw ?? {});
        const scope = input.account_id === undefined ? this.deps.currentAccount() : input.account_id;
        this.deps.assertWritableScope(scope);
        const ref = CREDENTIAL_REFS.image(input.providerId);
        await this.deps.workspace.setCredential(ref, input.apiKey, input.expectedBase);
        this.pendingImageChecks.delete(input.providerId);
        this.lastImageQueryMap.delete(input.providerId);
        const desc = await Promise.resolve(this.deps.credentials.describe(ref));
        return {
          ok: true,
          providerId: input.providerId,
          credentialRef: ref,
          descriptor: { configured: desc?.configured ?? false, writable: desc?.writable ?? true },
        };
      }
      case 'settings/shared/testImage': {
        const input = sharedSettingsCommands[method].parse(raw ?? {});
        const scope = input.account_id === undefined ? this.deps.currentAccount() : input.account_id;
        this.deps.assertWritableScope(scope);
        const id = input.providerId;
        const request = Symbol();
        this.pendingImageChecks.set(id, request);
        const assertCurrent = () => {
          signal?.throwIfAborted();
          if (this.pendingImageChecks.get(id) !== request) {
            throw new WewriteServiceError('image-check-stale', '图片配置已变化或已有更新的检查，本次结果已丢弃。');
          }
        };
        try {
          const result = await this.testImageProvider(input, assertCurrent, signal);
          assertCurrent();
          if (result.mode === 'access') this.lastImageQueryMap.set(id, result);
          return result;
        } finally {
          if (this.pendingImageChecks.get(id) === request) this.pendingImageChecks.delete(id);
        }
      }
      case 'settings/shared/testText': {
        const input = sharedSettingsCommands[method].parse(raw ?? {});
        const scope = input.account_id === undefined ? this.deps.currentAccount() : input.account_id;
        this.deps.assertWritableScope(scope);
        return this.testTextModel(input, signal);
      }
    }
  }

  private async readConfigurableProviders(liveIds: Set<string>) {
    const rawConfigurable = await Promise.resolve(this.deps.llm.listConfigurableProviders?.() ?? []);
    return (Array.isArray(rawConfigurable) ? rawConfigurable : [])
      .map((entry) => {
        const row = entry as {
          provider?: unknown;
          id?: unknown;
          displayName?: unknown;
          label?: unknown;
          name?: unknown;
          settingsNs?: unknown;
        };
        const id =
          typeof row?.provider === 'string' && row.provider.trim()
            ? row.provider.trim()
            : typeof row?.id === 'string' && row.id.trim()
              ? row.id.trim()
              : '';
        if (!id) return null;
        const label =
          typeof row?.displayName === 'string' && row.displayName.trim()
            ? row.displayName.trim()
            : typeof row?.label === 'string' && row.label.trim()
              ? row.label.trim()
              : typeof row?.name === 'string' && row.name.trim()
                ? row.name.trim()
                : id;
        const settingsNs = typeof row?.settingsNs === 'string' && row.settingsNs.trim() ? row.settingsNs.trim() : undefined;
        return { id, label, ...(settingsNs ? { settingsNs } : {}), active: liveIds.has(id) };
      })
      .filter(
        (item): item is { id: string; label: string; settingsNs?: string; active: boolean } => item !== null,
      );
  }

  private recommendAccountModel(
    providers: readonly SharedLlmProviderInfo[],
  ): SharedSettingsView['recommendedAccountModel'] {
    const accountProvider = providers.find((p) => p.isAccountProvider && p.models.length > 0);
    if (!accountProvider) return null;
    const preferred =
      accountProvider.models.find((m) => m === 'deepseek-chat') ??
      accountProvider.models.find((m) => m.includes('chat')) ??
      accountProvider.models[0];
    if (!preferred) return null;
    return {
      provider: accountProvider.id,
      providerName: accountProvider.name,
      model: preferred,
    };
  }

  async read(accountId: string | null): Promise<SharedSettingsView> {
    const isWorkspace = accountId === null;
    const refs = STUDIO_IMAGE_PROVIDERS.map(CREDENTIAL_REFS.image);
    if (isWorkspace) refs.push(CREDENTIAL_REFS.wechatSecret);
    const [config, llmProviders, harnessAuth] = await Promise.all([
      this.deps.workspace.getConfig(refs),
      this.deps.workspace.listDetailedLlmProviders(),
      this.readHarnessAuth(),
    ]);
    const liveIds = new Set(llmProviders.map((p) => p.id));
    const configurableProviders = await this.readConfigurableProviders(liveIds);

    const imageCredentials: Record<string, { configured: boolean; writable: boolean }> = {};
    for (const providerId of STUDIO_IMAGE_PROVIDERS) {
      const ref = CREDENTIAL_REFS.image(providerId);
      const desc = config.credentials[ref];
      imageCredentials[ref] = desc ?? { configured: false, writable: true };
    }

    const { provider, model } = config.settings.llmDefault;
    const pairKey = JSON.stringify([provider ?? '', model ?? '']);
    const textActivity = this.deps.workspace.modelActivity.text.read(JSON.stringify([provider, model]));
    const imagesActivity: Record<string, 'verified' | 'error'> = {};
    for (const id of STUDIO_IMAGE_PROVIDERS) {
      const state = this.deps.workspace.modelActivity.images.read(id);
      if (state) imagesActivity[id] = state;
    }

    const lastTextTest =
      this.lastTextTestRecord && this.lastTextTestRecord.key === pairKey ? this.lastTextTestRecord.result : null;
    const lastImageQueryTests = Object.fromEntries(this.lastImageQueryMap.entries());

    const workspaceWechatBound = Boolean(
      isWorkspace && config.settings.wechatAppId && config.credentials[CREDENTIAL_REFS.wechatSecret]?.configured,
    );

    return {
      scope: { accountId, isWorkspace, sharedAcrossAccounts: true },
      settings: {
        llmDefault: config.settings.llmDefault,
        imageProviders: config.imageProviders,
        defaultImageSize: config.settings.defaultImageSize,
        imageAspects: { openai: this.deps.workspace.imageAspect('openai'), youchuang: this.deps.workspace.imageAspect('youchuang') },
        agentToolsEnabled: config.settings.agentToolsEnabled,
        hotspotAggregatorUrl: config.settings.hotspotAggregatorUrl ?? '',
      },
      harnessAuth,
      recommendedAccountModel: this.recommendAccountModel(llmProviders),
      imageCredentials,
      llmProviders,
      configurableProviders,
      modelActivity: {
        ...(textActivity ? { text: textActivity } : {}),
        images: imagesActivity,
      },
      lastTextTest,
      lastImageQueryTests,
      wechatStatus: {
        isolatedByAccount: true,
        bound: isWorkspace ? workspaceWechatBound : false,
        canManageHere: isWorkspace,
        note: isWorkspace
          ? workspaceWechatBound
            ? '当前原工作区已配置公众号 AppID 与 AppSecret，草稿箱推送已就绪（锁定仅推草稿箱）。'
            : '当前原工作区尚未完整配置公众号 AppID / AppSecret，不影响本地出稿与导出。'
          : '公众号发布授权按账号独立隔离；当前命名账号尚未独立绑定公众号凭据，不会读取或修改原工作区公众号密钥。',
      },
    };
  }

  private async save(
    accountId: string | null,
    input: ReturnType<(typeof sharedSettingsCommands)['settings/shared/save']['parse']>,
  ): Promise<SharedSettingsView> {
    const patch: Record<string, unknown> = {};
    if (input.llmDefault !== undefined) {
      const prev = this.deps.workspace.settings.llmDefault;
      if (prev.provider !== input.llmDefault.provider || prev.model !== input.llmDefault.model) {
        this.lastTextTestRecord = null;
      }
      patch.llmDefault = input.llmDefault;
    }
    if (input.defaultImageSize !== undefined) patch.defaultImageSize = input.defaultImageSize;
    if (input.agentToolsEnabled !== undefined) patch.agentToolsEnabled = input.agentToolsEnabled;
    if (input.hotspotAggregatorUrl !== undefined) {
      const trimmed = input.hotspotAggregatorUrl.trim();
      if (trimmed) outboundUrl(trimmed);
      patch.hotspotAggregatorUrl = trimmed;
    }
    if (input.imageProviders !== undefined) {
      const normalized = input.imageProviders.map((entry) => {
        const expectedRef = CREDENTIAL_REFS.image(entry.providerId);
        if (entry.credentialRef !== expectedRef) {
          throw new Error(`图片供应商 ${entry.providerId} 仅允许使用受控凭据引用 ${expectedRef}`);
        }
        const baseUrl = entry.baseUrl?.trim();
        if (baseUrl) credentialBase(baseUrl);
        const model = entry.model?.trim();
        return {
          providerId: entry.providerId,
          credentialRef: expectedRef,
          ...(model ? { model } : {}),
          ...(baseUrl ? { baseUrl: baseUrl.replace(/\/+$/, '') } : {}),
        };
      });
      patch.imageProviders = normalized;
    }
    if (Object.keys(patch).length > 0) {
      await this.deps.workspace.setConfig(patch, []);
      if (input.imageProviders !== undefined) {
        // Invalidate removed providers too, including requests still in flight.
        this.pendingImageChecks.clear();
        this.lastImageQueryMap.clear();
      }
    }
    if (input.imageAspect) await this.deps.workspace.setImageAspect(input.imageAspect.provider, input.imageAspect.ratio);
    return this.read(accountId);
  }

  private async testTextModel(
    input: ReturnType<(typeof sharedSettingsCommands)['settings/shared/testText']['parse']>,
    signal?: AbortSignal,
  ): Promise<TextModelTestResult> {
    const started = Date.now();
    const savedDefault = this.deps.workspace.settings.llmDefault;
    const provider = (input.provider ?? savedDefault.provider ?? '').trim();
    const model = (input.model ?? savedDefault.model ?? '').trim();

    const [llmProviders, harnessAuth] = await Promise.all([
      this.deps.workspace.listDetailedLlmProviders(),
      this.readHarnessAuth(),
    ]);
    const matchedProvider = llmProviders.find((p) => p.id === provider);
    const checks: ImageProviderTestCheck[] = [];

    checks.push({
      label: 'Harness 登录状态',
      ok: harnessAuth.status !== 'signed-out' || (provider.length > 0 && provider !== 'deepseek-account'),
      detail: harnessAuth.detail,
    });
    checks.push({
      label: '文本供应商选择',
      ok: provider.length > 0,
      detail: provider
        ? `已选择供应商 ${provider}${matchedProvider ? `（${matchedProvider.name}，共发现 ${matchedProvider.models.length} 个模型）` : '（未在当前宿主活跃列表中发现）'}`
        : `尚未选择文本供应商（当前宿主共发现 ${llmProviders.length} 家可用供应商）`,
    });
    checks.push({
      label: '模型 ID 选择',
      ok: model.length > 0,
      detail: model
        ? matchedProvider && matchedProvider.models.length > 0
          ? matchedProvider.models.includes(model)
            ? `已选定模型 ${model}（位于宿主目录中）`
            : `已填写模型 ${model}（不在目录中，真实调用时以供应商校验为准）`
          : `已选定模型 ${model}`
        : '尚未选择模型 ID',
    });

    if (input.mode === 'catalog') {
      const ok = llmProviders.length > 0 && (!provider || Boolean(matchedProvider));
      const category: TextModelErrorCategory | null =
        llmProviders.length === 0
          ? harnessAuth.status === 'signed-out'
            ? 'not-signed-in'
            : 'host-error'
          : provider && !matchedProvider
            ? 'no-provider'
            : null;
      return {
        ok,
        mode: 'catalog',
        provider,
        model,
        testedAt: this.nowIso(),
        latencyMs: Math.max(1, Date.now() - started),
        category,
        summary:
          llmProviders.length > 0
            ? `已从宿主刷新目录：发现 ${llmProviders.length} 家文本供应商（${llmProviders.map((p) => p.id).join('、')}）。`
            : harnessAuth.status === 'signed-out'
              ? '当前宿主未发现可用文本供应商，且未登录 DeepSeek 账号。'
              : '已查询宿主目录，但当前尚未注册任何可用文本供应商。',
        detail:
          llmProviders.length > 0
            ? '供应商与模型目录刷新完成（未发起计费模型推理）。'
            : '请确认已在 Harness 原生设置中登录 DeepSeek 或配置第三方文本供应商 API Key，再点击「刷新供应商」。',
        checks,
      };
    }

    if (!provider) {
      return {
        ok: false,
        mode: input.mode,
        provider: '',
        model,
        testedAt: this.nowIso(),
        latencyMs: Math.max(1, Date.now() - started),
        category: 'no-provider',
        summary: TEXT_MODEL_ERROR_LABELS['no-provider'],
        detail:
          llmProviders.length > 0
            ? `请先从下拉框选择文本供应商（例如 ${llmProviders[0].id}）后再执行检查。`
            : '当前宿主尚未发现可用文本供应商，请先登录 DeepSeek 或在 Harness 原生「模型服务」配置供应商。',
        checks,
      };
    }

    if (!model) {
      return {
        ok: false,
        mode: input.mode,
        provider,
        model: '',
        testedAt: this.nowIso(),
        latencyMs: Math.max(1, Date.now() - started),
        category: 'no-model',
        summary: TEXT_MODEL_ERROR_LABELS['no-model'],
        detail: `已选择供应商 ${provider}，请进一步选择一个具体的模型 ID 后再测试。`,
        checks,
      };
    }

    if (input.mode === 'local') {
      const ok = Boolean(matchedProvider);
      const category: TextModelErrorCategory | null = ok ? null : 'host-error';
      return {
        ok,
        mode: 'local',
        provider,
        model,
        testedAt: this.nowIso(),
        latencyMs: Math.max(1, Date.now() - started),
        category,
        summary: ok
          ? `本地配置检查通过：${provider} / ${model} 已就绪（未联网、未消耗额度）。`
          : `所选供应商 ${provider} 未出现在当前宿主已注册列表中，请刷新目录确认。`,
        detail: ok
          ? '如需验证真实鉴权与推理连通性，请点击「真实模型调用测试」并确认执行。'
          : '可能原因：宿主适配器未激活、登录态已退出或第三方供应商尚未完成配置。',
        checks,
      };
    }

    // Live model call test requires explicit user confirmation
    if (!input.confirmLiveCall) {
      throw new WewriteServiceError(
        'live-test-confirm-required',
        '真实模型调用测试可能消耗少量额度，请先由用户主动确认后再发起。',
      );
    }

    const timeout = AbortSignal.timeout(15_000);
    const mergedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const llm = this.deps.llm as unknown as PipelineLlm;
    let finished = false;
    const probe: PipelineLlm = {
      async *stream(request) {
        for await (const chunk of await llm.stream({ ...request, signal: mergedSignal })) {
          if (chunk.type === 'finish') finished = (chunk.reason as { kind?: string } | undefined)?.kind === 'stop';
          yield chunk;
        }
      },
    };

    let result: TextModelTestResult;
    try {
      const outcome = await streamLlmText(
        probe,
        {
          purpose: 'studio-settings-live-probe',
          provider,
          model,
          system: 'Reply OK only.',
          user: 'ping',
          maxTokens: 16,
        },
        mergedSignal,
      );
      const latencyMs = Math.max(1, Date.now() - started);
      if (outcome.status === 'ok' && (!finished || outcome.text.trim().toUpperCase() !== 'OK')) {
        throw Error('模型未完整返回探测指令要求的 OK');
      }
      if (outcome.status === 'ok') {
        checks.push({
          label: '真实模型调用探针',
          ok: true,
          detail: `模型 ${provider} / ${model} 响应成功（耗时 ${latencyMs} ms）`,
        });
        result = {
          ok: true,
          mode: 'live',
          provider,
          model,
          testedAt: this.nowIso(),
          latencyMs,
          category: null,
          summary: `真实模型调用成功（${provider} / ${model}，耗时 ${latencyMs} ms）。`,
          detail: '所选供应商和模型已完成本次文本探测。',
          checks,
        };
      } else if (outcome.status === 'aborted') {
        checks.push({
          label: '真实模型调用探针',
          ok: false,
          detail: '请求在 15 秒内未完成或已取消',
        });
        result = {
          ok: false,
          mode: 'live',
          provider,
          model,
          testedAt: this.nowIso(),
          latencyMs,
          category: 'network-error',
          summary: TEXT_MODEL_ERROR_LABELS['network-error'],
          detail: '模型调用超时或被取消，请检查网络连接后重试。',
          checks,
        };
      } else {
        const classified = classifyTextModelError(outcome.code, outcome.message, harnessAuth.status);
        checks.push({
          label: '真实模型调用探针',
          ok: false,
          detail: classified.detail,
        });
        result = {
          ok: false,
          mode: 'live',
          provider,
          model,
          testedAt: this.nowIso(),
          latencyMs,
          category: classified.category,
          summary: `${TEXT_MODEL_ERROR_LABELS[classified.category]}（${provider} / ${model}）`,
          detail: classified.detail,
          checks,
        };
      }
    } catch (error) {
      const latencyMs = Math.max(1, Date.now() - started);
      const errCode = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : undefined;
      const errMsg = error instanceof Error ? error.message : String(error);
      const classified = classifyTextModelError(errCode, errMsg, harnessAuth.status);
      checks.push({
        label: '真实模型调用探针',
        ok: false,
        detail: classified.detail,
      });
      result = {
        ok: false,
        mode: 'live',
        provider,
        model,
        testedAt: this.nowIso(),
        latencyMs,
        category: classified.category,
        summary: `${TEXT_MODEL_ERROR_LABELS[classified.category]}（${provider} / ${model}）`,
        detail: classified.detail,
        checks,
      };
    }

    this.lastTextTestRecord = {
      key: JSON.stringify([provider, model]),
      result,
    };
    return result;
  }

  private async testImageProvider(
    input: ReturnType<(typeof sharedSettingsCommands)['settings/shared/testImage']['parse']>,
    assertCurrent: () => void,
    signal?: AbortSignal,
  ): Promise<ImageProviderTestResult> {
    const started = Date.now();
    const meta = IMAGE_PROVIDER_META[input.providerId];
    const localOnly = input.mode === 'local' || !meta.supportsModelsEndpoint;
    const saved = this.deps.workspace.settings.imageProviders.find((p) => p.providerId === input.providerId);
    const rawBaseUrl = (input.baseUrl ?? saved?.baseUrl ?? meta.defaultBaseUrl).trim();
    const model = (input.model ?? saved?.model ?? DEFAULT_PROVIDER_MODELS[input.providerId]).trim();
    const ref = CREDENTIAL_REFS.image(input.providerId);
    const desc = await Promise.resolve(this.deps.credentials.describe(ref));
    const configured = Boolean(desc?.configured);

    const checks: ImageProviderTestCheck[] = [];
    let safeBaseUrl = '';
    try {
      safeBaseUrl = credentialBase(rawBaseUrl);
      if (!localOnly && safeBaseUrl !== credentialBase(saved?.baseUrl ?? meta.defaultBaseUrl)) {
        throw new WewriteServiceError('image-base-unsaved', '请先保存所选供应商的 API 地址，再使用该供应商的凭据检查访问权限');
      }
      checks.push({ label: 'HTTPS API 地址校验', ok: true, detail: `符合公网 HTTPS 凭据出口规范（${safeBaseUrl}）` });
    } catch (error) {
      checks.push({
        label: 'HTTPS API 地址校验',
        ok: false,
        detail: error instanceof Error ? error.message : 'API 地址必须为无查询参数的公网 HTTPS 地址',
      });
    }

    checks.push({
      label: '模型 ID 配置',
      ok: model.length > 0,
      detail: model
        ? `已锁定模型 ${model}（严格按所选模型调用，不自动降级）`
        : '模型 ID 不能为空',
    });

    checks.push({
      label: 'API Key 凭据状态',
      ok: configured,
      detail: configured ? `凭据引用 ${ref} 已配置（不回显明文）` : `尚未配置 ${ref}，请先输入并保存 API Key`,
    });

    if (localOnly) {
      const label = '本机图片解码';
      try {
        await checkImageDecoder(signal);
        checks.push({ label, ok: true, detail: 'Python 和 Pillow 已成功读取测试图片' });
      } catch (error) {
        if (!(error instanceof LocalImageError)) throw error;
        checks.push({ label, ok: false, detail: error.message });
      }
    }
    const localOk = checks.every((item) => item.ok);
    if (localOnly || !localOk) {
      const status = localOk ? '本地配置检查通过' : '本地配置检查未通过，请按提示修正';
      return {
        ok: localOk,
        providerId: input.providerId,
        mode: 'local',
        billingRisk: 'none',
        model,
        baseUrl: safeBaseUrl,
        testedAt: this.nowIso(),
        latencyMs: Math.max(1, Date.now() - started),
        summary: meta.supportsModelsEndpoint
          ? `${status}（未联网，未验证模型权限）。`
          : `${status}。当前供应商未接入只读查询，未验证模型权限。`,
        checks,
      };
    }

    assertCurrent();
    const apiKey = unwrapCredential(await Promise.resolve(this.deps.credentials.resolve(ref, imageTarget(input.providerId, safeBaseUrl))));
    assertCurrent();
    if (!apiKey) {
      checks.push({ label: '只读模型权限探测', ok: false, detail: '无法从安全凭据库解析 API Key，请重新保存。' });
      const res: ImageProviderTestResult = {
        ok: false,
        providerId: input.providerId,
        mode: 'access',
        billingRisk: 'none',
        model,
        baseUrl: safeBaseUrl,
        testedAt: this.nowIso(),
        latencyMs: Math.max(1, Date.now() - started),
        summary: '凭据解析为空，请重新录入 API Key。',
        checks,
      };
      return res;
    }

    const fetchImpl = this.deps.fetchImpl ?? publicFetch;
    const deadline = AbortSignal.timeout(10_000);
    const mergedSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

    try {
      const response = await fetchImpl(`${safeBaseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: mergedSignal,
      });
      const bytes = await readBoundedBytes(response, 1024 * 1024, { signal: mergedSignal });
      const bodyText = new TextDecoder().decode(bytes);
      const latencyMs = Math.max(1, Date.now() - started);

      if (!response.ok) {
        const snippet = truncateMessage(redactLogText(bodyText, [apiKey]), 180);
        const detail =
          response.status === 401 || response.status === 403
            ? `鉴权未通过（HTTP ${response.status}）：请确认 API Key 有效且具备对应权限。`
            : `模型列表端点返回 HTTP ${response.status}：${snippet}`;
        checks.push({ label: '只读 /models 连接探测', ok: false, detail });
        const res: ImageProviderTestResult = {
          ok: false,
          providerId: input.providerId,
          mode: 'access',
          billingRisk: 'none',
          model,
          baseUrl: safeBaseUrl,
          testedAt: this.nowIso(),
          latencyMs,
          summary: `连接探测未通过（HTTP ${response.status}），未产生生图费用。`,
          checks,
        };
        return res;
      }

      let foundModel = false;
      let listedCount = 0;
      const availableModels: string[] = [];
      try {
        const parsed = JSON.parse(bodyText) as { data?: Array<{ id?: unknown; public_id?: unknown }> };
        if (Array.isArray(parsed.data)) {
          listedCount = parsed.data.length;
          for (const item of parsed.data) {
            if (typeof item?.id !== 'string' || !item.id.trim()) continue;
            // Youchuang accepts its catalog ID and the public alias used for generation.
            const ids = input.providerId === 'youchuang' ? [item.id, item.public_id] : [item.id];
            for (const id of ids) {
              if (typeof id !== 'string' || !id.trim()) continue;
              const mid = id.trim();
              if (mid === model) foundModel = true;
              if (mid.length > 200 || mid.includes(apiKey) || availableModels.includes(mid)) continue;
              if (mid === model && input.providerId === 'youchuang') availableModels.unshift(mid);
              else if (mid.toLowerCase().includes('image') || mid === model) availableModels.push(mid);
            }
          }
        } else throw Error();
      } catch {
        throw Error('供应商未返回有效的模型列表');
      }

      checks.push({
        label: '只读 /models 连接探测',
        ok: true,
        detail:
          listedCount > 0
            ? foundModel
              ? `鉴权通过，且账号模型列表中包含所选模型 ${model}（共返回 ${listedCount} 个模型；仅代表模型查询成功，不代表已执行真实生图）。`
              : `鉴权通过（共返回 ${listedCount} 个模型），列表中未显式列出 ${model}（部分中转/新模型不出现在 /models，真实生图时将严格按 ${model} 请求且不自动降级）。`
            : '鉴权与 HTTPS 连通性通过（仅发起只读 /models 查询，未调用生图接口）。',
      });

      const res: ImageProviderTestResult = {
        ok: true,
        providerId: input.providerId,
        mode: 'access',
        billingRisk: 'none',
        model,
        baseUrl: safeBaseUrl,
        testedAt: this.nowIso(),
        latencyMs,
        summary: foundModel
          ? `模型查询成功：鉴权通过且已发现 ${model}（未产生生图费用；真实生图结果另行记录）。`
          : `模型列表查询成功，未列出 ${model}。该模型的生图权限尚未验证。`,
        checks,
        ...(availableModels.length > 0 ? { availableModels: availableModels.slice(0, 20) } : {}),
      };
      return res;
    } catch (error) {
      const latencyMs = Math.max(1, Date.now() - started);
      const rawMessage = error instanceof Error ? error.message : String(error);
      const safeMessage = truncateMessage(redactLogText(rawMessage, [apiKey]), 220);
      const detail =
        error instanceof OutboundPolicyError
          ? `出站安全策略拦截：${safeMessage}`
          : `网络探测失败：${safeMessage}`;
      checks.push({ label: '只读 /models 连接探测', ok: false, detail });
      const res: ImageProviderTestResult = {
        ok: false,
        providerId: input.providerId,
        mode: 'access',
        billingRisk: 'none',
        model,
        baseUrl: safeBaseUrl,
        testedAt: this.nowIso(),
        latencyMs,
        summary: '连接探测失败，未产生生图费用。',
        checks,
      };
      return res;
    }
  }
}
