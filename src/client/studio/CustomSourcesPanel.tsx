import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  HOTSPOT_SOURCE_KIND_LABELS,
  type HotspotResearchItem,
  type HotspotResearchOverview,
  type HotspotSourceCategory,
  type HotspotSourceKind,
  type HotspotSourceTestResult,
  type HotspotSourceView,
} from '@/shared/hotspot-research';
import type { TopicCard } from '@/shared/topic-center';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton } from './ui';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const CATEGORY_LABELS: Record<HotspotSourceCategory, string> = {
  medical: '医学健康',
  industry: '行业动态',
  tech: '科技与 AI',
  general: '综合资讯',
};

export function CustomSourcesPanel({
  rpc,
  accountId,
  onTopicCreated,
  onSendToCompose,
}: {
  rpc: WewriteRpc;
  accountId: string;
  onTopicCreated: (id: string, title: string) => void;
  onSendToCompose: (title: string) => void;
}) {
  const [overview, setOverview] = useState<HotspotResearchOverview | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('all');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [savingSource, setSavingSource] = useState(false);
  const [savingTopicId, setSavingTopicId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testResult, setTestResult] = useState<HotspotSourceTestResult | null>(null);

  const [draftName, setDraftName] = useState('');
  const [draftKind, setDraftKind] = useState<HotspotSourceKind>('rss');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftCategory, setDraftCategory] = useState<HotspotSourceCategory>('medical');
  const [draftDesc, setDraftDesc] = useState('');
  const loadAbort = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    setLoading(true);
    setError('');
    try {
      const data = await rpc.call<HotspotResearchOverview>(
        'hotspot/research/overview',
        { account_id: accountId },
        controller.signal,
      );
      if (!controller.signal.aborted) setOverview(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [accountId, rpc]);

  useEffect(() => {
    void load();
    return () => loadAbort.current?.abort();
  }, [load]);

  // Strictly surface user-added custom sources by default (never default-showing HN / WHO / NIH).
  const customSources = useMemo(
    () => (overview?.sources ?? []).filter((src) => !src.builtIn),
    [overview],
  );
  const customSourceIds = useMemo(() => new Set(customSources.map((s) => s.id)), [customSources]);

  const customItems = useMemo(() => {
    const q = keyword.trim().toLocaleLowerCase();
    return (overview?.items ?? []).filter((item) => {
      if (!customSourceIds.has(item.sourceId)) return false;
      if (selectedSourceId !== 'all' && item.sourceId !== selectedSourceId) return false;
      if (!q) return true;
      return item.title.toLocaleLowerCase().includes(q) || item.summary.toLocaleLowerCase().includes(q);
    });
  }, [overview, customSourceIds, selectedSourceId, keyword]);

  const handleTestDraft = async () => {
    if (!draftName.trim() || !draftUrl.trim()) {
      setError('请先填写数据源名称与公网 HTTPS 地址后再测试连通性。');
      return;
    }
    setTesting(true);
    setError('');
    setTestResult(null);
    try {
      const result = await rpc.call<HotspotSourceTestResult>('hotspot/research/testSource', {
        account_id: accountId,
        draft: { name: draftName.trim(), kind: draftKind, url: draftUrl.trim() },
      });
      setTestResult(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const handleAddSource = async () => {
    if (!draftName.trim() || !draftUrl.trim()) {
      setError('请填写数据源名称与公网 HTTPS 地址。');
      return;
    }
    setSavingSource(true);
    setError('');
    setNotice('');
    try {
      const next = await rpc.call<HotspotResearchOverview>('hotspot/research/saveSource', {
        account_id: accountId,
        source: {
          name: draftName.trim(),
          kind: draftKind,
          url: draftUrl.trim(),
          enabled: true,
          category: draftCategory,
          description: draftDesc.trim(),
        },
      });
      setOverview(next);
      setDraftName('');
      setDraftUrl('');
      setDraftDesc('');
      setTestResult(null);
      setNotice('已保存并启用自定义数据源，点击「刷新自定义源」即可拉取最新文章。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingSource(false);
    }
  };

  const handleToggleSource = async (src: HotspotSourceView) => {
    setError('');
    try {
      const next = await rpc.call<HotspotResearchOverview>('hotspot/research/saveSource', {
        account_id: accountId,
        source: {
          id: src.id,
          name: src.name,
          kind: src.kind,
          url: src.url,
          enabled: !src.enabled,
          category: src.category,
          description: src.description,
        },
      });
      setOverview(next);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleDeleteSource = async (src: HotspotSourceView) => {
    setError('');
    try {
      const next = await rpc.call<HotspotResearchOverview>('hotspot/research/deleteSource', {
        account_id: accountId,
        sourceId: src.id,
      });
      setOverview(next);
      if (selectedSourceId === src.id) setSelectedSourceId('all');
      setNotice(`已移除自定义数据源「${src.name}」。`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleRefresh = async (sourceId?: string) => {
    const targets = sourceId
      ? [sourceId]
      : customSources.filter((s) => s.enabled).map((s) => s.id);
    if (!targets.length) {
      setError('当前尚未启用任何自定义数据源，请先在右侧添加一个 RSS / Atom 或 JSON 聚合源。');
      return;
    }
    setRefreshing(true);
    setError('');
    setNotice('');
    try {
      let latest = overview;
      for (const id of targets) {
        latest = await rpc.call<HotspotResearchOverview>('hotspot/research/refresh', {
          account_id: accountId,
          sourceId: id,
          limit: 30,
        });
      }
      if (latest) setOverview(latest);
      const results = latest?.sources.filter(src=>targets.includes(src.id)) ?? [];
      const count = (status:string)=>results.filter(src=>src.runtime.status===status).length;
      setNotice(`本次刷新：有内容 ${count('ok')} 个源，空结果 ${count('empty')} 个，失败 ${count('error')} 个。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveTopic = async (item: HotspotResearchItem) => {
    if (savingTopicId) return;
    setSavingTopicId(item.id);
    setError('');
    try {
      const created = await rpc.call<TopicCard>('topic/save', {
        account_id: accountId,
        id: crypto.randomUUID(),
        revision: 0,
        refs: [],
        titleSourceId: null,
        fields: {
          title: item.title.slice(0, 120),
          readers: '关注该行业动态的公众号读者',
          angle: [
            `来源：自定义数据源「${item.sourceName}」`,
            item.summary ? `摘要：${item.summary.slice(0, 180)}` : '',
            item.url ? `原文链接：${item.url}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          format: '深度解读',
          columnId: '',
          medical: false,
          origin: 'editor',
        },
      });
      onTopicCreated(created.id, created.fields.title);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingTopicId('');
    }
  };

  return (
    <div className="tc-v33-shell" data-testid="tc-custom-sources-panel">
      <section className="tc-v33-bar" aria-label="自定义数据源筛选与刷新">
        <div className="tc-v33-bar__row">
          <input
            type="search"
            className="tc-v33-input"
            aria-label="筛选自定义数据源内容"
            placeholder="在已抓取的行业站 / 公众号 RSS 条目中搜索关键词"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <select
            aria-label="按自定义数据源筛选"
            className="tc-v33-select"
            value={selectedSourceId}
            onChange={(e) => setSelectedSourceId(e.target.value)}
          >
            <option value="all">全部自定义源 ({customSources.length})</option>
            {customSources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.name} ({src.cachedCount})
              </option>
            ))}
          </select>
          <StudioButton
            primary
            data-testid="cs-refresh-custom-sources"
            disabled={refreshing || customSources.every((s) => !s.enabled)}
            onClick={() => void handleRefresh()}
          >
            <Icon name={refreshing ? 'loader-circle' : 'refresh-cw'} size={16} />
            <span>{refreshing ? '抓取中…' : '刷新自定义源'}</span>
          </StudioButton>
        </div>
      </section>

      {error ? (
        <div className="tc-error" role="alert" data-testid="cs-custom-error">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="tc-notice" role="status" data-testid="cs-custom-notice">
          {notice}
        </div>
      ) : null}

      <div className="tc-v33-grid">
        <section className="tc-v33-main" aria-label="自定义数据源发现流">
          {loading && !overview ? (
            <p className="tc-empty">正在读取当前账号的自定义数据源…</p>
          ) : customSources.length === 0 ? (
            <div className="tc-paper tc-v33-empty-box" data-testid="cs-custom-empty">
              <h3>接入你的专属行业站、公众号 RSS 或 JSON 榜单</h3>
              <p>
                所有自定义地址均经过公网出站安全策略校验（拒绝内网/本机地址、限制响应体积与超时），默认不混入海外通用榜单。在右侧填写一个 RSS / Atom 订阅链接或 JSON Feed / DailyHot 接口并测试连通后，即可一键抓取并带入创作工作台。
              </p>
            </div>
          ) : customItems.length === 0 ? (
            <div className="tc-paper tc-v33-empty-box">
              <h3>已配置 {customSources.length} 个自定义数据源，暂无待看条目</h3>
              <p>点击上方「刷新自定义源」或右侧单源刷新按钮即可立即拉取最新内容。</p>
            </div>
          ) : (
            <div className="tc-v33-item-list" data-testid="cs-custom-items-list">
              {customItems.map((item) => (
                <article key={item.id} className="tc-paper tc-v33-item-card" data-testid="cs-custom-item-card">
                  <div className="tc-v33-item-meta">
                    <span className="tc-badge">{item.sourceName}</span>
                    <span>{HOTSPOT_SOURCE_KIND_LABELS[item.sourceKind]}</span>
                    {item.stale && <span>上次缓存</span>}
                    {item.publishedAt ? <span>{item.publishedAt}</span> : null}
                  </div>
                  <h4 className="tc-v33-item-title">
                    {item.url ? (
                      <a href={item.url} target="_blank" rel="noreferrer">
                        {item.title}
                      </a>
                    ) : (
                      item.title
                    )}
                  </h4>
                  {item.summary ? <p className="tc-v33-item-snippet">{item.summary}</p> : null}
                  <div className="tc-v33-item-actions">
                    <StudioButton
                      disabled={savingTopicId === item.id}
                      onClick={() => void handleSaveTopic(item)}
                    >
                      {savingTopicId === item.id ? '写入中…' : '加入选题池'}
                    </StudioButton>
                    <StudioButton primary onClick={() => onSendToCompose(item.title)}>
                      带入工作台生成标题
                    </StudioButton>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <aside className="tc-v33-rail" aria-label="自定义数据源管理">
          <section className="tc-paper tc-v33-rail-card" data-testid="cs-custom-sources-list">
            <header className="tc-v33-subhead">
              <h3>已接入数据源</h3>
              <small>{customSources.length} 个</small>
            </header>
            {customSources.length === 0 ? (
              <p className="tc-muted">尚未添加自定义数据源。</p>
            ) : (
              <ul className="tc-v33-source-list">
                {customSources.map((src) => (
                  <li key={src.id} className="tc-v33-source-row" data-testid={`cs-custom-source-${src.id}`}>
                    <div className="tc-v33-source-row__top">
                      <strong>{src.name}</strong>
                      <span className="tc-badge" data-warn={src.runtime.status === 'error' ? 'true' : undefined}>
                        {!src.enabled
                          ? '已停用'
                          : src.runtime.status === 'ok'
                            ? `${src.cachedCount} 条`
                            : src.runtime.status === 'error'
                              ? '异常'
                              : src.runtime.status === 'empty' ? '本次无结果' : '待刷新'}
                      </span>
                    </div>
                    <small className="tc-muted">
                      {CATEGORY_LABELS[src.category]} · {HOTSPOT_SOURCE_KIND_LABELS[src.kind]}
                    </small>
                    {src.runtime.lastError ? <p className="tc-v33-source-err">{src.runtime.lastError}</p> : null}
                    <div className="tc-v33-source-row__acts">
                      <button type="button" className="tc-v33-link-btn" onClick={() => void handleRefresh(src.id)}>
                        刷新
                      </button>
                      <button type="button" className="tc-v33-link-btn" onClick={() => void handleToggleSource(src)}>
                        {src.enabled ? '停用' : '启用'}
                      </button>
                      <button type="button" className="tc-v33-link-btn is-danger" onClick={() => void handleDeleteSource(src)}>
                        删除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="tc-paper tc-v33-rail-card" data-testid="cs-custom-source-form">
            <header className="tc-v33-subhead">
              <h3>新增自定义数据源</h3>
              <small>公网 HTTPS 白名单</small>
            </header>
            <div className="tc-v33-form">
              <label>
                数据源名称
                <input
                  data-testid="cs-source-name-input"
                  placeholder="例如：丁香园 RSS / 行业精选榜"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                />
              </label>
              <label>
                接口类型
                <select
                  data-testid="cs-source-kind-select"
                  value={draftKind}
                  onChange={(e) => setDraftKind(e.target.value as HotspotSourceKind)}
                >
                  <option value="rss">RSS / Atom 订阅源</option>
                  <option value="dailyhot">JSON Feed / DailyHotApi</option>
                </select>
              </label>
              <label>
                订阅地址（HTTPS）
                <input
                  data-testid="cs-source-url-input"
                  placeholder="https://example.com/feed.xml"
                  value={draftUrl}
                  onChange={(e) => setDraftUrl(e.target.value)}
                />
              </label>
              <label>
                赛道分类
                <select
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value as HotspotSourceCategory)}
                >
                  <option value="medical">医学健康</option>
                  <option value="industry">行业动态</option>
                  <option value="tech">科技与 AI</option>
                  <option value="general">综合资讯</option>
                </select>
              </label>
              <label>
                备注说明（可选）
                <input
                  placeholder="用途或更新频率说明"
                  value={draftDesc}
                  onChange={(e) => setDraftDesc(e.target.value)}
                />
              </label>

              {testResult ? (
                <div
                  className={testResult.ok ? 'tc-notice' : 'tc-error'}
                  data-testid="cs-source-test-result"
                >
                  <strong>{testResult.ok ? `连通通过（${testResult.itemCount} 条 · ${testResult.latencyMs}ms）` : '连通测试未通过'}</strong>
                  <div>{testResult.message}</div>
                  {testResult.sampleTitles.length ? (
                    <small>示例：{testResult.sampleTitles.slice(0, 2).join(' / ')}</small>
                  ) : null}
                </div>
              ) : null}

              <div className="tc-v33-item-actions">
                <StudioButton
                  data-testid="cs-test-source-btn"
                  disabled={testing || savingSource}
                  onClick={() => void handleTestDraft()}
                >
                  {testing ? '测试中…' : '测试连通性'}
                </StudioButton>
                <StudioButton
                  primary
                  data-testid="cs-save-source-btn"
                  disabled={savingSource || testing}
                  onClick={() => void handleAddSource()}
                >
                  {savingSource ? '保存中…' : '保存并启用'}
                </StudioButton>
              </div>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
