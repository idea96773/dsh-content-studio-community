import { useEffect, useRef, useState } from 'react';
import {
  CREDENTIAL_REFS,
  DEFAULT_PROVIDER_MODELS,
  STUDIO_IMAGE_PROVIDERS,
  type ImageProviderId,
} from '@/shared/image-provider-ids';
import { IMAGE_ASPECTS, aspectLabel, isStudioImageModel, legacyAspect, type ImageAspect } from '@/shared/image-aspect';
import type { ImageProviderConfig } from '@/shared/contract';
import {
  IMAGE_PROVIDER_META,
  TEXT_MODEL_ERROR_LABELS,
  TEXT_MODEL_USAGE_MODULES,
  type ImageProviderTestResult,
  type SharedSettingsView,
  type TextModelTestResult,
} from '@/shared/shared-settings';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { focusOverlayEntry, setOverlayOpen } from '../chat/overlay-bridge';
import { StudioButton } from './ui';

interface ModelsProps {
  view: SharedSettingsView;
  rpc: WewriteRpc;
  accountId: string | null;
  onUpdated: (next: SharedSettingsView) => Promise<void> | void;
  onRefresh: () => Promise<void>;
}

function formatTimeShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

function testModeLabel(mode: TextModelTestResult['mode']): string {
  if (mode === 'live') return '真实模型调用测试';
  if (mode === 'catalog') return '供应商与模型目录检查';
  return '本地配置检查';
}

export function TextModelCard({ view, rpc, accountId, onUpdated, onRefresh }: ModelsProps) {
  const savedProvider = view.settings.llmDefault.provider ?? '';
  const savedModel = view.settings.llmDefault.model ?? '';

  const [provider, setProvider] = useState(savedProvider);
  const [model, setModel] = useState(savedModel);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [testing, setTesting] = useState<TextModelTestResult['mode'] | null>(null);
  const [confirmingLive, setConfirmingLive] = useState(false);
  const [showAllProviders, setShowAllProviders] = useState(false);
  const [localTestResult, setLocalTestResult] = useState<TextModelTestResult | null>(view.lastTextTest);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setProvider(savedProvider);
    setModel(savedModel);
  }, [savedProvider, savedModel]);

  useEffect(() => {
    setLocalTestResult(view.lastTextTest);
  }, [savedProvider, savedModel, view.lastTextTest]);

  const activeProvider = view.llmProviders.find((item) => item.id === provider);
  const models = activeProvider?.models ?? (model ? [model] : []);
  const isSavedConfigured = Boolean(savedProvider && savedModel);
  const isDirty = provider !== savedProvider || model !== savedModel;

  const displayedTest =
    localTestResult &&
    localTestResult.provider === provider &&
    localTestResult.model === model
      ? localTestResult
      : null;

  const showAccountRecommendation =
    Boolean(view.recommendedAccountModel) &&
    (!isSavedConfigured ||
      savedProvider !== view.recommendedAccountModel?.provider ||
      savedModel !== view.recommendedAccountModel?.model);

  async function saveTarget(targetProvider: string, targetModel: string, allowClear = false) {
    if (!allowClear && (!targetProvider.trim() || !targetModel.trim())) {
      setError('请先选择宿主已注册的文本供应商与模型 ID，空白配置不能作为有效默认模型保存。');
      setNotice('');
      return;
    }
    setSaving(true);
    setNotice('');
    setError('');
    setConfirmingLive(false);
    try {
      const next = await rpc.call<SharedSettingsView>('settings/shared/save', {
        account_id: accountId,
        llmDefault:
          targetProvider.trim() && targetModel.trim()
            ? { provider: targetProvider.trim(), model: targetModel.trim() }
            : {},
      });
      await onUpdated(next);
      setLocalTestResult(next.lastTextTest);
      setNotice(
        targetProvider.trim() && targetModel.trim()
          ? `已保存默认文本模型：${targetProvider.trim()} / ${targetModel.trim()}（对所有账号生效）。`
          : '已清空默认文本模型配置。',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleRefreshProviders() {
    setRefreshing(true);
    setError('');
    setNotice('');
    try {
      await onRefresh();
      setNotice('已重新拉取 Harness 宿主文本供应商与模型目录。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }

  async function runTextTest(mode: TextModelTestResult['mode'], confirmLiveCall = false) {
    setTesting(mode);
    setError('');
    setNotice('');
    if (mode !== 'live') setConfirmingLive(false);
    try {
      const res = await rpc.call<TextModelTestResult>('settings/shared/testText', {
        account_id: accountId,
        mode,
        provider: provider.trim(),
        model: model.trim(),
        ...(mode === 'live' ? { confirmLiveCall } : {}),
      });
      setLocalTestResult(res);
      setConfirmingLive(false);
      if (mode !== 'local') {
        await onRefresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(null);
    }
  }

  function renderAuthBadge() {
    if (view.harnessAuth.status === 'signed-in') {
      return <span className="cs-set-badge cs-set-badge--ok">已登录 DeepSeek</span>;
    }
    if (view.harnessAuth.status === 'signed-out') {
      return <span className="cs-set-badge cs-set-badge--warn">未登录账号</span>;
    }
    return <span className="cs-set-badge cs-set-badge--neutral">宿主未提供接口</span>;
  }

  function renderSaveBadge() {
    if (isDirty) return <span className="cs-set-badge cs-set-badge--warn">有未保存修改</span>;
    if (isSavedConfigured) return <span className="cs-set-badge cs-set-badge--ok">已保存生效</span>;
    return <span className="cs-set-badge cs-set-badge--warn">未配置</span>;
  }

  function renderTestSummaryBadge() {
    if (displayedTest?.mode === 'live') {
      return displayedTest.ok ? (
        <span className="cs-set-badge cs-set-badge--ok">真实调用通过</span>
      ) : (
        <span className="cs-set-badge cs-set-badge--err">真实调用失败</span>
      );
    }
    if (displayedTest) {
      return displayedTest.ok ? (
        <span className="cs-set-badge cs-set-badge--neutral">仅通过静态/目录检查</span>
      ) : (
        <span className="cs-set-badge cs-set-badge--warn">前置检查未通过</span>
      );
    }
    if (!isDirty && view.modelActivity.text === 'verified') {
      return <span className="cs-set-badge cs-set-badge--ok">业务调用已验证</span>;
    }
    if (!isDirty && view.modelActivity.text === 'error') {
      return <span className="cs-set-badge cs-set-badge--err">近期调用异常</span>;
    }
    return <span className="cs-set-badge cs-set-badge--neutral">尚未测试</span>;
  }

  const cardStatusBadge =
    displayedTest?.mode === 'live' && displayedTest.ok
      ? { cls: 'cs-set-badge cs-set-badge--ok', text: '真实连接已验证' }
      : displayedTest?.mode === 'live' && !displayedTest.ok
        ? { cls: 'cs-set-badge cs-set-badge--err', text: '连接测试异常' }
        : isSavedConfigured
          ? { cls: 'cs-set-badge cs-set-badge--ok', text: '已配置 · 待测真连接' }
          : { cls: 'cs-set-badge cs-set-badge--warn', text: '未配置' };

  return (
    <>
      {/* 紧凑单栏文本模型配置（移除旧版 5 列拥挤概览与右侧 40% 说明文档墙） */}
      {showAccountRecommendation && view.recommendedAccountModel ? (
        <section className="cs-set-callout cs-set-callout--ok" aria-label="检测到 DeepSeek 账号推荐模型">
          <div>
            <strong>
              已检测到 DeepSeek 登录账号通道：{view.recommendedAccountModel.providerName}（{view.recommendedAccountModel.model}）
            </strong>
            <p>
              该通道直接复用您当前已登录的 DeepSeek 账号凭据，无需重复填写 API Key。点击右侧按钮即可在工作台内一键选用并保存为默认文本模型。
            </p>
          </div>
          <div className="cs-set-actions">
            <StudioButton
              primary
              disabled={saving}
              onClick={() => {
                const rec = view.recommendedAccountModel;
                if (!rec) return;
                setProvider(rec.provider);
                setModel(rec.model);
                void saveTarget(rec.provider, rec.model);
              }}
            >
              <Icon name="check" size={16} />
              <span>一键启用 DeepSeek 账号模型</span>
            </StudioButton>
          </div>
        </section>
      ) : view.harnessAuth.status === 'signed-in' && view.llmProviders.length === 0 ? (
        <section className="cs-set-callout cs-set-callout--warn" aria-label="已登录但未发现文本供应商">
          <div>
            <strong>已检测到 DeepSeek 登录态，但宿主暂未向插件返回可用文本供应商</strong>
            <p>
              这通常是因为账号通道尚未初始化完成或宿主中未启用默认文本供应商。建议先点击下方「刷新供应商」重试；若仍为空，再前往 Harness 原生设置核对模型服务或 API Key。
            </p>
          </div>
          <StudioButton disabled={refreshing} onClick={() => void handleRefreshProviders()}>
            <Icon name="refresh-cw" size={16} />
            <span>{refreshing ? '刷新中…' : '刷新供应商'}</span>
          </StudioButton>
        </section>
      ) : view.llmProviders.length === 0 ? (
        <section className="cs-set-callout cs-set-callout--warn" aria-label="暂无可用文本供应商">
          <div>
            <strong>当前未发现可用的宿主文本供应商</strong>
            <p>
              若您尚未在 Harness 中登录 DeepSeek 账号或配置第三方文本模型 API Key，文本模型下拉框将为空。完成登录或填写 API Key 后，点击「刷新供应商」即可直接选用。
            </p>
          </div>
          <StudioButton disabled={refreshing} onClick={() => void handleRefreshProviders()}>
            <Icon name="refresh-cw" size={16} />
            <span>{refreshing ? '刷新中…' : '刷新供应商'}</span>
          </StudioButton>
        </section>
      ) : null}

      {/* 单栏主配置卡（Linear 风格居中单栏） */}
      <div className="cs-set-single">
        <section className="cs-set-card" aria-label="默认文本模型配置">
          <div className="cs-set-card-head">
            <h2>默认文本模型配置</h2>
            <div className="cs-set-actions">
              {renderAuthBadge()}
              {renderSaveBadge()}
              {renderTestSummaryBadge()}
              <span className={cardStatusBadge.cls}>{cardStatusBadge.text}</span>
            </div>
          </div>

          <p className="cs-set-feedback-note">
            直接复用 DeepSeek Harness 宿主已注册的供应商、登录态与密钥，不在工作台重复存放文本 API 明文密钥。选择后点击保存即可对所有业务账号生效。
          </p>

          <div className="cs-set-form">
            <label className="cs-set-field">
              <span>模型供应商</span>
              <select
                aria-label="文本模型供应商"
                value={provider}
                onChange={(e) => {
                  const id = e.target.value;
                  setProvider(id);
                  const found = view.llmProviders.find((item) => item.id === id);
                  setModel(found?.models[0] ?? '');
                  setNotice('');
                  setError('');
                  setConfirmingLive(false);
                }}
              >
                <option value="">
                  {view.llmProviders.length > 0 ? '请选择宿主已发现的文本供应商' : '暂无可用供应商（请先刷新或配置宿主）'}
                </option>
                {view.llmProviders.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{item.id} · {item.models.length} 个模型）
                  </option>
                ))}
                {provider && !view.llmProviders.some((item) => item.id === provider) ? (
                  <option value={provider}>{provider}（当前保存值 · 宿主未返回）</option>
                ) : null}
              </select>
              <small>
                {activeProvider?.isAccountProvider
                  ? '该供应商直接复用您已登录的 DeepSeek 账号通道，无需额外输入 API Key。'
                  : '展示宿主当前已启用的文本模型供应商；新增其他供应商后可点击下方「刷新供应商」加载。'}
              </small>
            </label>

            <label className="cs-set-field">
              <span>模型 ID</span>
              <select
                aria-label="文本模型名称"
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  setNotice('');
                  setError('');
                  setConfirmingLive(false);
                }}
              >
                <option value="">{provider ? '请选择该供应商下的模型 ID' : '请先选择模型供应商'}</option>
                {models.map((item) => (
                  <option key={item} value={item}>{item}</option>
                ))}
                {model && !models.includes(model) ? <option value={model}>{model}（当前保存值）</option> : null}
              </select>
              <small>保存后将作为工作台各文本 AI 能力的默认模型，不会在后台静默降级或替换。</small>
            </label>

            <div className="cs-set-actions">
              <StudioButton primary disabled={saving} onClick={() => void saveTarget(provider, model)}>
                {saving ? '保存中…' : '保存默认文本模型'}
              </StudioButton>
              <StudioButton disabled={refreshing} onClick={() => void handleRefreshProviders()}>
                <Icon name="refresh-cw" size={16} />
                <span>{refreshing ? '刷新中…' : '刷新供应商'}</span>
              </StudioButton>
              {isSavedConfigured ? (
                <StudioButton disabled={saving} onClick={() => void saveTarget('', '', true)}>
                  清空默认配置
                </StudioButton>
              ) : null}
            </div>

            {notice ? <p className="cs-set-feedback-ok" role="status">{notice}</p> : null}
            {error ? <p className="cs-set-feedback-err" role="alert">{error}</p> : null}
          </div>

          {/* 连接测试专区 */}
          <div className="cs-set-test-section" aria-label="文本模型连接测试">
            <h3>连接与可用性测试</h3>
            <p className="cs-set-feedback-note">
              提供三层验证：「本地配置检查」不联网；「检查供应商与模型列表」只核对宿主目录不消耗额度；「真实模型调用测试」将发起一次最小真实请求，需确认后执行。
            </p>
            <div className="cs-set-actions">
              <StudioButton disabled={testing !== null} onClick={() => void runTextTest('local')}>
                {testing === 'local' ? '检查中…' : '本地配置检查'}
              </StudioButton>
              <StudioButton disabled={testing !== null} onClick={() => void runTextTest('catalog')}>
                {testing === 'catalog' ? '检查中…' : '检查供应商与模型列表'}
              </StudioButton>
              <StudioButton
                disabled={testing !== null}
                onClick={() => {
                  setError('');
                  setConfirmingLive((prev) => !prev);
                }}
              >
                <Icon name="plug-zap" size={16} />
                <span>{testing === 'live' ? '测试调用中…' : '真实模型调用测试'}</span>
              </StudioButton>
            </div>

            {confirmingLive ? (
              <div className="cs-set-confirm-box" role="region" aria-label="真实调用测试确认">
                <p>
                  <strong>即将发起一次真实文本模型调用：</strong>
                  目标为 <code>{provider || '未选供应商'} / {model || '未选模型'}</code>，仅发送极短探测指令（要求返回 OK），可能消耗极少量账号或 API 额度。确认现在执行吗？
                </p>
                <div className="cs-set-actions">
                  <StudioButton
                    primary
                    disabled={testing !== null || !provider || !model}
                    onClick={() => void runTextTest('live', true)}
                  >
                    {testing === 'live' ? '正在调用…' : '确认发起真实测试'}
                  </StudioButton>
                  <StudioButton onClick={() => setConfirmingLive(false)}>取消</StudioButton>
                </div>
              </div>
            ) : null}

            {displayedTest ? (
              <div
                className={
                  displayedTest.ok
                    ? 'cs-set-test-result cs-set-test-result--ok'
                    : 'cs-set-test-result cs-set-test-result--fail'
                }
                role="status"
              >
                <div className="cs-set-actions">
                  <strong>{displayedTest.summary}</strong>
                  {displayedTest.category ? (
                    <span className="cs-set-badge cs-set-badge--err">
                      {TEXT_MODEL_ERROR_LABELS[displayedTest.category]}
                    </span>
                  ) : (
                    <span className="cs-set-badge cs-set-badge--ok">检查通过</span>
                  )}
                </div>
                <div className="cs-set-test-meta">
                  <span>模式：{testModeLabel(displayedTest.mode)}</span>
                  <span>供应商：{displayedTest.provider || '未选择'}</span>
                  <span>模型：{displayedTest.model || '未选择'}</span>
                  <span>时间：{formatTimeShort(displayedTest.testedAt)}</span>
                  <span>耗时：{displayedTest.latencyMs}ms</span>
                </div>
                {displayedTest.detail ? <span>诊断说明：{displayedTest.detail}</span> : null}
                <ul className="cs-set-test-checks">
                  {displayedTest.checks.map((chk) => (
                    <li key={chk.label}>
                      <span>{chk.ok ? '通过' : '未通过'}</span> · <b>{chk.label}</b>：{chk.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>

        {/* 配置指引收进可展开折叠条，不再以 40% 说明墙挤占主表单 */}
        <details className="cs-set-fold" aria-label="配置指引与宿主边界">
          <summary>查看配置说明、宿主边界与可配置供应商（{view.configurableProviders.length} 家）</summary>
          <div className="cs-set-fold-body">
            <div className="cs-set-guide-box">
              <strong>1. 已登录 DeepSeek 如何直接使用</strong>
              <span>
                在 DeepSeek Harness 登录个人账号后，宿主会提供 <code>deepseek-account</code> 通道，在上方选中并保存即可启用。
              </span>
            </div>
            <div className="cs-set-guide-box">
              <strong>2. 临时前往 Harness 原生设置</strong>
              <span>仅在新增第三方文本供应商 API Key 或重新登录账号时需要前往宿主原生设置。</span>
              {view.configurableProviders.length > 0 ? (() => {
                const activeItems = view.configurableProviders.filter((item) => item.active);
                const inactiveItems = view.configurableProviders.filter((item) => !item.active);
                const visibleInactive = showAllProviders ? inactiveItems : inactiveItems.slice(0, 4);
                const hiddenCount = inactiveItems.length - visibleInactive.length;
                return (
                  <div className="cs-set-provider-tags" aria-label="宿主声明的可配置供应商">
                    {[...activeItems, ...visibleInactive].map((item) => (
                      <span key={item.id} className="cs-set-provider-tag">
                        <span>{item.label}</span>
                        <span className={item.active ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--neutral'}>
                          {item.active ? '已发现' : '待配置'}
                        </span>
                      </span>
                    ))}
                    {hiddenCount > 0 ? (
                      <button
                        type="button"
                        className="cs-set-preset"
                        onClick={() => setShowAllProviders(true)}
                      >
                        展开其余 {hiddenCount} 家
                      </button>
                    ) : showAllProviders && inactiveItems.length > 4 ? (
                      <button
                        type="button"
                        className="cs-set-preset"
                        onClick={() => setShowAllProviders(false)}
                      >
                        收起列表
                      </button>
                    ) : null}
                  </div>
                );
              })() : null}
            </div>
            <div className="cs-set-actions">
              <StudioButton
                onClick={() => {
                  setOverlayOpen(false);
                  focusOverlayEntry();
                }}
              >
                <Icon name="external-link" size={16} />
                <span>临时前往 Harness 原生设置</span>
              </StudioButton>
            </div>
          </div>
        </details>
      </div>

      {/* 区域 D：真实代码调用链核对的模型使用范围 */}
      <section className="cs-set-card" aria-label="默认文本模型使用范围">
        <div className="cs-set-card-head">
          <h2>默认文本模型使用范围</h2>
          <span className="cs-set-badge cs-set-badge--neutral">按当前版本真实调用链核对</span>
        </div>
        <p className="cs-set-feedback-note">
          以下列表严格对应当前代码中的实际调用行为：标明「已接入默认模型」的模块会使用本页保存的模型；未接入自动 AI 调用的审核门禁会如实标注。
        </p>
        <div className="cs-set-scope-grid">
          {TEXT_MODEL_USAGE_MODULES.map((mod) => (
            <div key={mod.id} className="cs-set-scope-item">
              <div className="cs-set-scope-top">
                <span>{mod.name}</span>
                {mod.mode === 'default-text-model' ? (
                  <span className="cs-set-badge cs-set-badge--ok">已接入默认模型</span>
                ) : mod.mode === 'harness-session' ? (
                  <span className="cs-set-badge cs-set-badge--neutral">跟随原生会话</span>
                ) : (
                  <span className="cs-set-badge cs-set-badge--warn">人工与规则门禁</span>
                )}
              </div>
              <p>{mod.description}</p>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

// Match the canonical address returned by the host, including implicit HTTPS ports.
function matchesImageBase(input: string, checked: string) {
  try {
    return new URL(input.trim()).href.replace(/\/+$/, '') === checked;
  } catch {
    return false;
  }
}

export function ImageModelCard({ view, rpc, accountId, onUpdated, onRefresh }: ModelsProps) {
  const [chain, setChain] = useState<ImageProviderConfig[]>([...view.settings.imageProviders]);
  const [selectedId, setSelectedId] = useState<ImageProviderId>(
    (view.settings.imageProviders[0]?.providerId as ImageProviderId | undefined) ?? 'openai',
  );
  const [defaultSize, setDefaultSize] = useState(view.settings.defaultImageSize);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<'local' | 'access' | null>(null);
  const [testResult, setTestResult] = useState<ImageProviderTestResult | null>(null);
  const checkRevision = useRef(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setChain([...view.settings.imageProviders]);
    setDefaultSize(view.settings.defaultImageSize);
  }, [view.settings.imageProviders, view.settings.defaultImageSize]);

  const selectedEntry = chain.find((item) => item.providerId === selectedId);
  const selectedEntryBase = selectedEntry?.baseUrl ?? IMAGE_PROVIDER_META[selectedId].defaultBaseUrl;
  const selectedEntryModel = selectedEntry?.model ?? DEFAULT_PROVIDER_MODELS[selectedId];

  useEffect(() => {
    setBaseUrl(selectedEntryBase);
    setModel(selectedEntryModel);
  }, [selectedId, selectedEntryBase, selectedEntryModel]);

  useEffect(() => {
    setApiKey('');
    setNotice('');
    setError('');
  }, [selectedId]);

  useEffect(() => {
    // A delayed reply belongs to the form that initiated it.
    checkRevision.current++;
    setTestResult(null);
    setTesting(null);
  }, [selectedId, model, baseUrl, apiKey, view, accountId]);

  const supportsAspects = isStudioImageModel(selectedId, model.trim() || DEFAULT_PROVIDER_MODELS[selectedId]);
  const savedAspect = selectedId === 'youchuang'
    ? view.settings.imageAspects?.youchuang ?? '4:3'
    : view.settings.imageAspects?.openai ?? legacyAspect[view.settings.defaultImageSize];
  const [aspect, setAspect] = useState<ImageAspect>(savedAspect);
  useEffect(() => setAspect(savedAspect), [savedAspect, selectedId]);

  const meta = IMAGE_PROVIDER_META[selectedId];
  const credRef = CREDENTIAL_REFS.image(selectedId);
  const credDesc = view.imageCredentials[credRef];
  const realGenActivity = view.modelActivity.images[selectedId];
  const pendingKey = Boolean(apiKey.trim());
  const checkDisabled = saving || testing !== null || pendingKey;
  const cached = view.lastImageQueryTests[selectedId];
  const cachedMatches = meta.supportsModelsEndpoint && cached?.providerId === selectedId &&
    cached.model === model.trim() && matchesImageBase(baseUrl, cached.baseUrl);
  const lastQuery = pendingKey || saving ? null : testResult ?? (cachedMatches ? cached : null);
  const primaryProvider = chain[0];
  const primaryId = primaryProvider?.providerId ?? 'openai';
  const primaryHasAspects = isStudioImageModel(primaryId, primaryProvider?.model || DEFAULT_PROVIDER_MODELS[primaryId]);
  const primaryAspect = primaryId === 'youchuang' ? view.settings.imageAspects?.youchuang ?? '4:3'
    : primaryHasAspects ? view.settings.imageAspects?.openai ?? legacyAspect[view.settings.defaultImageSize] : legacyAspect[view.settings.defaultImageSize];
  const configuredCount = chain.filter(
    (entry) => view.imageCredentials[entry.credentialRef]?.configured,
  ).length;

  async function persistChain(nextChain: ImageProviderConfig[], message = '已保存图像供应商优先级（对所有账号生效）。') {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const next = await rpc.call<SharedSettingsView>('settings/shared/save', {
        account_id: accountId,
        imageProviders: nextChain,
      });
      await onUpdated(next);
      setNotice(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function saveSelectedProvider() {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const cleanedBase = baseUrl.trim().replace(/\/+$/, '');
      const cleanedModel = model.trim() || DEFAULT_PROVIDER_MODELS[selectedId];
      const nextEntry: ImageProviderConfig = {
        providerId: selectedId,
        credentialRef: credRef,
        model: cleanedModel,
        ...(cleanedBase && cleanedBase !== meta.defaultBaseUrl ? { baseUrl: cleanedBase } : {}),
      };
      const exists = chain.some((item) => item.providerId === selectedId);
      const nextChain = exists
        ? chain.map((item) => (item.providerId === selectedId ? nextEntry : item))
        : [nextEntry, ...chain];

      let next = await rpc.call<SharedSettingsView>('settings/shared/save', {
        account_id: accountId,
        imageProviders: nextChain,
        ...(supportsAspects ? { imageAspect: { provider: selectedId, ratio: aspect } } : { defaultImageSize: defaultSize }),
      });
      if (apiKey.trim()) {
        await rpc.call('settings/shared/setImageKey', {
          account_id: accountId, providerId: selectedId, apiKey: apiKey.trim(),
          expectedBase: cleanedBase || meta.defaultBaseUrl,
        });
        setApiKey('');
        next = await rpc.call<SharedSettingsView>('settings/shared/read', {account_id: accountId});
      }
      await onUpdated(next);
      setNotice(`已保存 ${meta.label} 配置（模型锁定为 ${cleanedModel}，调用时不自动降级）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function runTest(mode: 'local' | 'access') {
    if (checkDisabled || (mode === 'access' && !meta.supportsModelsEndpoint)) return;
    const revision = ++checkRevision.current;
    setTesting(mode);
    setError('');
    setNotice('');
    try {
      const res = await rpc.call<ImageProviderTestResult>('settings/shared/testImage', {
        account_id: accountId,
        providerId: selectedId,
        mode,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
      });
      if (revision !== checkRevision.current) return;
      setTestResult(res);
      if (res.mode === 'access') {
        await onRefresh();
      }
    } catch (err) {
      if (revision === checkRevision.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (revision === checkRevision.current) setTesting(null);
    }
  }

  function moveProvider(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= chain.length) return;
    const next = [...chain];
    [next[index], next[target]] = [next[target], next[index]];
    void persistChain(next);
  }

  return (
    <>
      {/* 图像模型状态概览条 */}
      <section className="cs-set-strip cs-set-strip--four" aria-label="图像模型服务状态概览">
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">优先图像供应商</span>
          <span className="cs-set-stat-value">
            {primaryProvider
              ? IMAGE_PROVIDER_META[primaryProvider.providerId as ImageProviderId]?.label ?? primaryProvider.providerId
              : '尚未配置'}
          </span>
          <span className="cs-set-stat-note">默认生图比例：{aspectLabel[primaryAspect]}{primaryHasAspects && (primaryId === 'openai' && primaryAspect === 'auto' ? ' · high' : ' · high · 1K')}</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">优先锁定模型</span>
          <span className="cs-set-stat-value">
            {primaryProvider?.model ??
              (primaryProvider
                ? DEFAULT_PROVIDER_MODELS[primaryProvider.providerId as ImageProviderId]
                : '未选择')}
          </span>
          <span className="cs-set-stat-note">严格按指定模型调用，绝不自动降级</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">安全密钥状态</span>
          <span className={credDesc?.configured ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--warn'}>
            {selectedEntry && credDesc?.configured ? `当前供应商已配（共 ${configuredCount} 家）` : `当前供应商未启用或缺少密钥（已配 ${configuredCount} 家）`}
          </span>
          <span className="cs-set-stat-note">保存后仅显示配置状态</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">模型查询 vs 真实生图</span>
          <div className="cs-set-actions">
            <span
              className={
                lastQuery?.mode === 'access'
                  ? lastQuery.ok
                    ? 'cs-set-badge cs-set-badge--ok'
                    : 'cs-set-badge cs-set-badge--err'
                  : 'cs-set-badge cs-set-badge--neutral'
              }
            >
              {lastQuery?.mode === 'access'
                ? lastQuery.ok
                  ? '模型查询通过'
                  : '模型查询异常'
                : meta.supportsModelsEndpoint ? '尚未查询模型' : '未接入模型查询'}
            </span>
            <span
              className={
                realGenActivity === 'verified'
                  ? 'cs-set-badge cs-set-badge--ok'
                  : realGenActivity === 'error'
                    ? 'cs-set-badge cs-set-badge--err'
                    : 'cs-set-badge cs-set-badge--neutral'
              }
            >
              {realGenActivity === 'verified'
                ? '真实生图已验证'
                : realGenActivity === 'error'
                  ? '真实生图异常'
                  : '尚未真实生图'}
            </span>
          </div>
          <span className="cs-set-stat-note">两项状态独立展示，不将免费目录查询冒充真实生图成功</span>
        </div>
      </section>

      {/* 60/40 双栏：左侧配置与探测，右侧优先级与说明 */}
      <div className="cs-set-split">
        <section className="cs-set-card" aria-label="图像供应商详细配置">
          <div className="cs-set-card-head">
            <h2>{meta.label}</h2>
            <span className={credDesc?.configured ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--warn'}>
              {credDesc?.configured ? '密钥已安全保存' : '尚未填写密钥'}
            </span>
          </div>

          <div className="cs-set-pill-row" role="tablist" aria-label="选择要配置的图像供应商">
            {STUDIO_IMAGE_PROVIDERS.map((id) => {
              const configured = chain.some(entry => entry.providerId === id && view.imageCredentials[entry.credentialRef]?.configured);
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selectedId === id}
                  className={selectedId === id ? 'cs-set-pill cs-set-pill--active' : 'cs-set-pill'}
                  onClick={() => setSelectedId(id)}
                >
                  <span>{id === 'openai' ? 'OpenAI (GPT Image 2.6)' : id === 'youchuang' ? '优创 AI' : id}</span>
                  {configured ? <span>· 已配</span> : null}
                </button>
              );
            })}
          </div>

          <div className="cs-set-form-grid">
            <label className="cs-set-field cs-set-field--full">
              <span>API 基址（必须为公网 HTTPS）</span>
              <input
                type="url"
                aria-label="图像供应商 API 地址" readOnly={selectedId === 'youchuang'}
                value={baseUrl}
                placeholder={meta.defaultBaseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
              <small>官方默认地址：{meta.defaultBaseUrl}；内网 IP、localhost 与明文 HTTP 将被安全策略拦截。</small>
            </label>

            <label className="cs-set-field cs-set-field--full">
              <span>模型 ID（严格锁定，绝不自动降级）</span>
              <input
                type="text"
                aria-label="图像模型 ID" readOnly={selectedId === 'youchuang'}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
              <div className="cs-set-preset-row" aria-label="快捷选择预设模型">
                {meta.presets.map((preset) => {
                  const foundInProbe = lastQuery?.availableModels?.includes(preset);
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={model === preset ? 'cs-set-preset cs-set-preset--active' : 'cs-set-preset'}
                      onClick={() => setModel(preset)}
                    >
                      {preset}
                      {foundInProbe ? ' · 列表已收录' : ''}
                    </button>
                  );
                })}
              </div>
              <small>
                {selectedId === 'youchuang' ? '使用优创专用 API Key，默认 high 画质、1K 档，固定 ZQPL 渠道。' : selectedId === 'openai'
                  ? '默认使用 Sunburst，可选择 Flare。默认 high 画质、1K 档。选择「自适应」时，输出尺寸由接口决定。'
                  : '支持从预设标签选择，或手动填写供应商支持的完整模型 ID。'}
              </small>
            </label>

            <label className="cs-set-field cs-set-image-control">
              <span>API Key</span>
              <input
                type="password"
                aria-label="图像供应商 API Key"
                autoComplete="off"
                value={apiKey}
                placeholder={credDesc?.configured ? '已配置密钥，留空保持不变，输入新值可覆盖' : '输入 API Key 后点击保存'}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>

            <label className="cs-set-field cs-set-image-control">
              <span>默认生图比例</span>
              {supportsAspects ? (
                <select aria-label="默认生图比例" value={aspect} onChange={e => setAspect(e.target.value as ImageAspect)}>
                  {IMAGE_ASPECTS.map(value => <option key={value} value={value}>{aspectLabel[value]}</option>)}
                </select>
              ) : (
                <select aria-label="默认生图比例" value={defaultSize}
                  onChange={e => setDefaultSize(e.target.value as keyof typeof legacyAspect)}>
                  {Object.entries(legacyAspect).map(([size, ratio]) => (
                    <option key={size} value={size}>{size.includes('1344') ? '约 ' : ''}{aspectLabel[ratio]}</option>
                  ))}
                </select>
              )}
            </label>
          </div>

          <div className="cs-set-actions">
            <StudioButton primary disabled={saving} onClick={() => void saveSelectedProvider()}>
              {saving ? '保存中…' : '保存图像供应商配置'}
            </StudioButton>
            <StudioButton disabled={checkDisabled} onClick={() => void runTest('local')}>
              {testing === 'local' ? '检查中…' : '本地配置检查'}
            </StudioButton>
            {meta.supportsModelsEndpoint && (
              <StudioButton disabled={checkDisabled} onClick={() => void runTest('access')}>
                <Icon name="plug-zap" size={16} />
                <span>{testing === 'access' ? '查询中…' : '查询模型权限（免费只读）'}</span>
              </StudioButton>
            )}
          </div>

          <p className="cs-set-feedback-note">
            {pendingKey ? '请先保存新密钥，再检查配置。' : <>
              「本地配置检查」用本机测试图片验证解码，不联网。
              {meta.supportsModelsEndpoint
                ? <>「查询模型权限」只读取 <code>/models</code>，不生成图片。</>
                : '当前供应商未接入只读模型查询，本地检查不验证模型权限。'}
            </>}
          </p>

          {notice ? <p className="cs-set-feedback-ok" role="status">{notice}</p> : null}
          {error ? <p className="cs-set-feedback-err" role="alert">{error}</p> : null}

          {lastQuery ? (
            <div
              className={
                lastQuery.ok
                  ? 'cs-set-test-result cs-set-test-result--ok'
                  : 'cs-set-test-result cs-set-test-result--fail'
              }
              role="status"
            >
              <div className="cs-set-actions">
                <strong>{lastQuery.summary}</strong>
                <span className={lastQuery.ok ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--err'}>
                  {lastQuery.mode === 'access' ? '免费 /models 权限探测' : '本地配置检查'}
                </span>
              </div>
              <div className="cs-set-test-meta">
                <span>供应商：{lastQuery.providerId}</span>
                <span>目标模型：{lastQuery.model}</span>
                <span>时间：{formatTimeShort(lastQuery.testedAt)}</span>
                <span>耗时：{lastQuery.latencyMs}ms</span>
              </div>
              <ul className="cs-set-test-checks">
                {lastQuery.checks.map((chk) => (
                  <li key={chk.label}>
                    <span>{chk.ok ? '通过' : '未通过'}</span> · <b>{chk.label}</b>：{chk.detail}
                  </li>
                ))}
              </ul>
              {lastQuery.availableModels && lastQuery.availableModels.length > 0 ? (
                <span>
                  本次查询列出的图像模型：{lastQuery.availableModels.slice(0, 8).join('、')}
                </span>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* 右侧 40%：优先级顺序与防降级说明 */}
        <aside className="cs-set-card" aria-label="图像供应商优先级与策略">
          <div className="cs-set-card-head">
            <h2>调用优先级顺序</h2>
            <span className="cs-set-badge cs-set-badge--neutral">{chain.length} 家</span>
          </div>

          <div className="cs-set-chain-list">
            {!chain.length && <p className="cs-set-feedback-note">尚未启用图像供应商。选择供应商并保存配置即可添加。</p>}
            {chain.map((item, idx) => {
              const id = item.providerId as ImageProviderId;
              const configured = view.imageCredentials[item.credentialRef]?.configured;
              return (
                <div
                  className={selectedId === id ? 'cs-set-chain-row cs-set-chain-row--active' : 'cs-set-chain-row'}
                  key={item.providerId}
                >
                  <div className="cs-set-chain-info">
                    <strong>
                      {idx + 1}. {IMAGE_PROVIDER_META[id]?.label ?? item.providerId}
                    </strong>
                    <small>
                      模型：{item.model ?? DEFAULT_PROVIDER_MODELS[id]}
                      {item.baseUrl ? ` · ${item.baseUrl}` : ' · 官方默认地址'}
                    </small>
                  </div>
                  <div className="cs-set-actions">
                    <span className={configured ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--neutral'}>
                      {configured ? '密钥已配' : '未配密钥'}
                    </span>
                    <StudioButton onClick={() => setSelectedId(id)}>编辑</StudioButton>
                    <StudioButton disabled={idx === 0 || saving} onClick={() => moveProvider(idx, -1)}>
                      上移
                    </StudioButton>
                    <StudioButton disabled={idx === chain.length - 1 || saving} onClick={() => moveProvider(idx, 1)}>
                      下移
                    </StudioButton>
                    <StudioButton disabled={saving} onClick={() => void persistChain(
                      chain.filter(entry => entry.providerId !== id),
                      `已从调用顺序移除 ${IMAGE_PROVIDER_META[id].label}。已保存的密钥可在重新添加时使用。`,
                    )}>移除</StudioButton>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="cs-set-guide-box">
            <strong>GPT Image 2.6 与计费安全原则</strong>
            <ul>
              <li>明确指定 <code>gpt-image-2.6-sunburst</code> 或 <code>gpt-image-2.6-flare</code> 后，若账号暂无该模型权限，系统将直接报错提示，绝不静默降级为旧版本模型。</li>
              <li>设置页内的「查询模型权限」只访问只读模型列表接口，不产生图片生成费用；真实生图仅在您于文章生产或视觉工作室主动触发时执行。</li>
            </ul>
          </div>
        </aside>
      </div>
    </>
  );
}
