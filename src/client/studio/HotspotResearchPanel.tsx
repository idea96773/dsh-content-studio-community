import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  HOTSPOT_ERROR_CATEGORY_LABELS,
  HOTSPOT_SOURCE_KIND_LABELS,
  type HotspotResearchItem,
  type HotspotResearchOverview,
  type HotspotSourceCategory,
  type HotspotSourceKind,
  type HotspotSourceTestResult,
  type HotspotSourceView,
  type PeerResearchHotspotItem,
} from '@/shared/hotspot-research';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import { StudioButton } from './ui';
import './hotspot-research.css';

function formatStamp(iso: string | null): string {
  if (!iso) return '尚未拉取';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

interface SourceFormDraft {
  id?: string;
  name: string;
  kind: HotspotSourceKind;
  url: string;
  enabled: boolean;
  category: HotspotSourceCategory;
  description: string;
}

const EMPTY_DRAFT: SourceFormDraft = {
  name: '',
  kind: 'rss',
  url: '',
  enabled: true,
  category: 'medical',
  description: '',
};

export function HotspotResearchPanel({
  rpc,
  accountId,
  embedded = false,
  onTopicCreated,
}: {
  rpc: WewriteRpc;
  accountId: string | null;
  embedded?: boolean;
  onTopicCreated?: (topicId: string, title: string) => void;
}) {
  const { navigate, startGeneration } = useStore();
  const [overview, setOverview] = useState<HotspotResearchOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [viewMode, setViewMode] = useState<'live' | 'peer'>('live');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [onlyHits, setOnlyHits] = useState(false);
  const [keywordDraft, setKeywordDraft] = useState('');

  const [showManager, setShowManager] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [draft, setDraft] = useState<SourceFormDraft>(EMPTY_DRAFT);
  const [savingSource, setSavingSource] = useState(false);
  const [testingDraft, setTestingDraft] = useState(false);
  const [testResult, setTestResult] = useState<{ target: string; result: HotspotSourceTestResult } | null>(null);
  const [creatingTopicId, setCreatingTopicId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadOverview = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError('');
    try {
      const data = await rpc.call<HotspotResearchOverview>(
        'hotspot/research/overview',
        { account_id: accountId },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setOverview(data);
      if (data.summary.failedCount > 0 && data.summary.liveItemCount === 0) {
        setShowManager(true);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }, [rpc, accountId]);

  useEffect(() => {
    void loadOverview();
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [loadOverview]);

  async function refreshSources(sourceId?: string) {
    if (refreshing) return;
    setRefreshing(true);
    setBusySourceId(sourceId ?? null);
    setError('');
    setNotice('');
    try {
      const data = await rpc.call<HotspotResearchOverview>('hotspot/research/refresh', {
        account_id: accountId,
        ...(sourceId ? { sourceId } : {}),
        limit: 40,
      });
      setOverview(data);
      if (data.summary.failedCount > 0) {
        setShowManager(true);
        setNotice(
          data.summary.healthyCount > 0
            ? `已刷新：${data.summary.healthyCount} 个源成功，${data.summary.failedCount} 个源失败（已在数据源诊断中列出原因）。`
            : `刷新完成，但当前 ${data.summary.failedCount} 个启用数据源拉取失败，请在下方查看具体诊断与恢复建议。`,
        );
      } else {
        setNotice(`已刷新 ${data.summary.healthyCount} 个数据源，当前共 ${data.summary.liveItemCount} 条在线热点。`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
      setBusySourceId(null);
    }
  }

  async function testSingleSource(source: HotspotSourceView) {
    setBusySourceId(source.id);
    setError('');
    try {
      const result = await rpc.call<HotspotSourceTestResult>('hotspot/research/testSource', {
        account_id: accountId,
        sourceId: source.id,
      });
      setTestResult({ target: source.name, result });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySourceId(null);
    }
  }

  async function testDraftSource() {
    if (!draft.name.trim() || !draft.url.trim()) {
      setError('请先填写数据源名称和公网地址，再测试连接。');
      return;
    }
    setTestingDraft(true);
    setError('');
    try {
      const result = await rpc.call<HotspotSourceTestResult>('hotspot/research/testSource', {
        account_id: accountId,
        draft: { name: draft.name.trim(), kind: draft.kind, url: draft.url.trim() },
      });
      setTestResult({ target: draft.name.trim(), result });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingDraft(false);
    }
  }

  async function toggleSourceEnabled(source: HotspotSourceView) {
    setBusySourceId(source.id);
    setError('');
    try {
      const data = await rpc.call<HotspotResearchOverview>('hotspot/research/saveSource', {
        account_id: accountId,
        source: {
          id: source.id,
          name: source.name,
          kind: source.kind,
          url: source.url,
          enabled: !source.enabled,
          category: source.category,
          description: source.description,
        },
      });
      setOverview(data);
      setNotice(`已${source.enabled ? '停用' : '启用'}数据源「${source.name}」。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySourceId(null);
    }
  }

  async function submitSource(event: FormEvent) {
    event.preventDefault();
    if (savingSource) return;
    setSavingSource(true);
    setError('');
    setNotice('');
    try {
      const data = await rpc.call<HotspotResearchOverview>('hotspot/research/saveSource', {
        account_id: accountId,
        source: {
          ...(draft.id ? { id: draft.id } : {}),
          name: draft.name.trim(),
          kind: draft.kind,
          url: draft.url.trim(),
          enabled: draft.enabled,
          category: draft.category,
          description: draft.description.trim(),
        },
      });
      setOverview(data);
      setShowEditor(false);
      setDraft(EMPTY_DRAFT);
      setNotice('数据源配置已保存。可点击「刷新」立即拉取。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSource(false);
    }
  }

  async function removeSource(source: HotspotSourceView) {
    setBusySourceId(source.id);
    setError('');
    try {
      const data = await rpc.call<HotspotResearchOverview>('hotspot/research/deleteSource', {
        account_id: accountId,
        sourceId: source.id,
      });
      setOverview(data);
      setNotice(`已删除自定义数据源「${source.name}」。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySourceId(null);
    }
  }

  async function updateKeywords(next: string[]) {
    setError('');
    try {
      const data = await rpc.call<HotspotResearchOverview>('hotspot/research/saveKeywords', {
        account_id: accountId,
        keywords: next,
      });
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function addKeyword() {
    const word = keywordDraft.trim();
    if (!word || !overview) return;
    if (overview.keywords.includes(word)) {
      setKeywordDraft('');
      return;
    }
    setKeywordDraft('');
    void updateKeywords([...overview.keywords, word]);
  }

  async function convertLiveToTopic(item: HotspotResearchItem) {
    if (!accountId) return;
    setCreatingTopicId(item.id);
    setError('');
    setNotice('');
    try {
      const id = crypto.randomUUID();
      const angleLines = [
        `热点来源：${item.sourceName}（${HOTSPOT_SOURCE_KIND_LABELS[item.sourceKind]}）`,
        item.url ? `原文链接：${item.url}` : '',
        item.summary ? `原始摘要：${item.summary}` : '',
        item.stale ? '注意：此条目来自上次缓存快照，写作前请复核最新进展。' : '',
      ]
        .filter(Boolean)
        .join('\n');
      await rpc.call('topic/save', {
        account_id: accountId,
        id,
        revision: 0,
        fields: {
          title: item.title.slice(0, 120),
          origin: 'editor',
          readers: '',
          angle: angleLines,
          columnId: '',
          format: '',
          medical: false,
        },
        refs: [],
      });
      setNotice(`已将「${item.title.slice(0, 36)}」转为当前账号选题池草案。`);
      onTopicCreated?.(id, item.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingTopicId(null);
    }
  }

  async function convertPeerToTopic(item: PeerResearchHotspotItem) {
    if (!accountId) return;
    setCreatingTopicId(`peer:${item.id}`);
    setError('');
    setNotice('');
    try {
      const id = crypto.randomUUID();
      const angleLines = [
        '来源类型：本地已导入同行资料（非实时全网热度）',
        item.publisher ? `同行发布方：${item.publisher}` : '',
        item.question ? `切入问题：${item.question}` : '',
        item.tags.length > 0 ? `主题标签：${item.tags.join('、')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      await rpc.call('topic/save', {
        account_id: accountId,
        id,
        revision: 0,
        fields: {
          title: item.title.slice(0, 120),
          origin: 'peer',
          readers: '',
          angle: angleLines,
          columnId: '',
          format: '',
          medical: false,
        },
        refs: [],
      });
      setNotice(`已将本地同行资料「${item.title.slice(0, 36)}」转为选题草案。`);
      onTopicCreated?.(id, item.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingTopicId(null);
    }
  }

  const keywords = useMemo(() => overview?.keywords ?? [], [overview?.keywords]);
  const hitText = useCallback(
    (text: string) => keywords.some((kw) => kw && text.toLocaleLowerCase().includes(kw.toLocaleLowerCase())),
    [keywords],
  );

  const visibleLive = useMemo(() => {
    const items = overview?.items ?? [];
    const term = query.trim().toLocaleLowerCase();
    return items.filter((item) => {
      if (sourceFilter !== 'all' && item.sourceId !== sourceFilter) return false;
      if (onlyHits && !hitText(`${item.title} ${item.summary}`)) return false;
      if (term && !`${item.title} ${item.summary} ${item.sourceName}`.toLocaleLowerCase().includes(term)) return false;
      return true;
    });
  }, [overview, sourceFilter, onlyHits, hitText, query]);

  const visiblePeer = useMemo(() => {
    const items = overview?.peerItems ?? [];
    const term = query.trim().toLocaleLowerCase();
    return items.filter((item) => {
      const hay = `${item.title} ${item.question} ${item.publisher} ${item.tags.join(' ')}`;
      if (onlyHits && !hitText(hay)) return false;
      if (term && !hay.toLocaleLowerCase().includes(term)) return false;
      return true;
    });
  }, [overview, onlyHits, hitText, query]);

  const body = (
    <div className="hr-wrap">
      <section className="hr-summary-bar" aria-label="热点研究概览">
        <div className="hr-metrics">
          <div>
            <span>启用数据源</span>
            <strong>{overview?.summary.enabledCount ?? 0}</strong>
          </div>
          <div>
            <span>正常可用</span>
            <strong>{overview?.summary.healthyCount ?? 0}</strong>
          </div>
          <div>
            <span>异常源</span>
            <strong data-warn={(overview?.summary.failedCount ?? 0) > 0}>{overview?.summary.failedCount ?? 0}</strong>
          </div>
          <div>
            <span>在线热点</span>
            <strong>{overview?.summary.liveItemCount ?? 0}</strong>
          </div>
          <div>
            <span>本地同行参考</span>
            <strong>{overview?.summary.peerItemCount ?? 0}</strong>
          </div>
          <div>
            <span>最近检测</span>
            <strong>{formatStamp(overview?.lastRefreshAt ?? null)}</strong>
          </div>
        </div>
        <div className="hr-actions">
          <StudioButton primary disabled={refreshing || loading} onClick={() => void refreshSources()}>
            <Icon name={refreshing ? 'loader-circle' : 'refresh-cw'} size={12} />
            {refreshing ? '正在刷新…' : '刷新全部源'}
          </StudioButton>
          <StudioButton onClick={() => setShowManager((v) => !v)}>
            <Icon name="settings" size={12} />
            {showManager ? '收起数据源管理' : '管理数据源与诊断'}
          </StudioButton>
          <StudioButton onClick={() => navigate({ kind: 'settings', section: 'hotspots' })}>
            设置中心
          </StudioButton>
        </div>
      </section>

      {error && <div className="tc-error" role="alert">{error}</div>}
      {notice && <div className="tc-notice" role="status">{notice}</div>}
      {overview?.hasStaleItems && (
        <div className="tc-warning" role="status">
          部分数据源本次刷新失败，已为您保留上次成功抓取的缓存热点并标注「缓存」。可展开「管理数据源与诊断」查看具体失败原因。
        </div>
      )}

      {showManager && overview && (
        <section className="hr-card hr-manager" aria-label="热点数据源管理与诊断">
          <header className="hr-card-head">
            <div>
              <h2>数据源状态与连接诊断</h2>
              <p>所有公网抓取均执行严格出站安全策略（AUD-09，禁止内网地址、不安全重定向与超限响应）。</p>
            </div>
            <StudioButton
              primary
              onClick={() => {
                setDraft(EMPTY_DRAFT);
                setShowEditor(true);
                setTestResult(null);
              }}
            >
              <Icon name="plus" size={12} />
              新增数据源
            </StudioButton>
          </header>

          {testResult && (
            <div className={testResult.result.ok ? 'tc-notice' : 'tc-error'} role="status">
              <strong>连接测试 · {testResult.target}：</strong>
              {testResult.result.category ? `[${HOTSPOT_ERROR_CATEGORY_LABELS[testResult.result.category]}] ` : ''}
              {testResult.result.message}（{testResult.result.latencyMs} ms）
              {testResult.result.sampleTitles.length > 0 && (
                <div className="hr-samples">样本：{testResult.result.sampleTitles.join(' / ')}</div>
              )}
            </div>
          )}

          {showEditor && (
            <form className="hr-source-form" onSubmit={(e) => void submitSource(e)}>
              <h3>{draft.id ? '编辑数据源' : '新增自定义热点数据源'}</h3>
              <div className="hr-form-grid">
                <label>
                  数据源名称
                  <input
                    required
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder="例如：丁香园 RSS / 行业 DailyHotApi"
                  />
                </label>
                <label>
                  数据源类型
                  <select
                    value={draft.kind}
                    onChange={(e) => setDraft({ ...draft, kind: e.target.value as HotspotSourceKind })}
                  >
                    <option value="rss">RSS / Atom 订阅源 (XML)</option>
                    <option value="dailyhot">DailyHotApi 兼容接口 (JSON)</option>
                    <option value="hackernews">Hacker News Algolia 格式</option>
                  </select>
                </label>
                <label className="hr-span-2">
                  公网请求地址（HTTPS / HTTP）
                  <input
                    required
                    type="url"
                    value={draft.url}
                    onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                    placeholder="https://example.com/rss.xml 或 https://hot.example.com/zhihu"
                  />
                </label>
                <label>
                  内容分类
                  <select
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value as HotspotSourceCategory })}
                  >
                    <option value="medical">医疗健康</option>
                    <option value="tech">科技与 AI</option>
                    <option value="industry">行业资讯</option>
                    <option value="general">综合热点</option>
                  </select>
                </label>
                <label>
                  说明备注（选填）
                  <input
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    placeholder="记录适用赛道或更新频率"
                  />
                </label>
              </div>
              <div className="hr-actions">
                <StudioButton disabled={testingDraft || savingSource} onClick={() => void testDraftSource()}>
                  {testingDraft ? '测试中…' : '测试连接'}
                </StudioButton>
                <StudioButton onClick={() => setShowEditor(false)}>取消</StudioButton>
                <StudioButton primary type="submit" disabled={savingSource}>
                  {savingSource ? '保存中…' : '保存数据源'}
                </StudioButton>
              </div>
            </form>
          )}

          <div className="hr-source-list">
            {overview.sources.map((src) => {
              const statusBadge =
                src.runtime.status === 'ok'
                  ? '正常'
                  : src.runtime.status === 'error'
                    ? `失败 · ${src.runtime.errorCategory ? HOTSPOT_ERROR_CATEGORY_LABELS[src.runtime.errorCategory] : '异常'}`
                    : src.runtime.status === 'empty'
                      ? '返回为空'
                      : '未拉取';
              return (
                <article key={src.id} className="hr-source-row" data-enabled={src.enabled}>
                  <div className="hr-source-info">
                    <div className="hr-source-title">
                      <strong>{src.name}</strong>
                      <span className="tc-badge">{HOTSPOT_SOURCE_KIND_LABELS[src.kind]}</span>
                      <span
                        className="tc-badge"
                        data-warn={src.runtime.status === 'error' || src.runtime.status === 'empty'}
                      >
                        {statusBadge}
                      </span>
                      {!src.enabled && <span className="tc-badge" data-warn="true">已停用</span>}
                    </div>
                    <p className="hr-source-url">{src.url}</p>
                    {src.description && <p className="hr-source-desc">{src.description}</p>}
                    <p className="hr-source-meta">
                      最近成功：{formatStamp(src.runtime.lastSuccessAt)} · 缓存条目：{src.cachedCount} 条
                      {src.runtime.latencyMs !== null ? ` · 耗时 ${src.runtime.latencyMs} ms` : ''}
                    </p>
                    {src.runtime.lastError && (
                      <p className="hr-source-err" role="status">
                        诊断：{src.runtime.lastError}
                      </p>
                    )}
                  </div>
                  <div className="hr-source-ops">
                    <StudioButton
                      disabled={busySourceId === src.id || refreshing}
                      onClick={() => void refreshSources(src.id)}
                    >
                      刷新
                    </StudioButton>
                    <StudioButton
                      disabled={busySourceId === src.id}
                      onClick={() => void testSingleSource(src)}
                    >
                      测试
                    </StudioButton>
                    <StudioButton
                      disabled={busySourceId === src.id}
                      onClick={() => void toggleSourceEnabled(src)}
                    >
                      {src.enabled ? '停用' : '启用'}
                    </StudioButton>
                    {!src.builtIn && (
                      <>
                        <StudioButton
                          onClick={() => {
                            setDraft({
                              id: src.id,
                              name: src.name,
                              kind: src.kind,
                              url: src.url,
                              enabled: src.enabled,
                              category: src.category,
                              description: src.description,
                            });
                            setShowEditor(true);
                          }}
                        >
                          编辑
                        </StudioButton>
                        <StudioButton
                          disabled={busySourceId === src.id}
                          onClick={() => void removeSource(src)}
                        >
                          删除
                        </StudioButton>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <div className="hr-main-grid">
        <section className="hr-card hr-feed" aria-label="热点条目列表">
          <div className="hr-feed-toolbar">
            <div className="hr-segment" role="group" aria-label="信息源分类">
              <button
                type="button"
                aria-pressed={viewMode === 'live'}
                onClick={() => setViewMode('live')}
              >
                在线热点源 ({overview?.items.length ?? 0})
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'peer'}
                onClick={() => setViewMode('peer')}
              >
                本地同行资料 ({overview?.peerItems.length ?? 0})
              </button>
            </div>
            <div className="hr-filter-row">
              <input
                type="search"
                aria-label="搜索热点"
                placeholder="搜索标题、来源或关键词"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {viewMode === 'live' && overview && (
                <select
                  aria-label="按数据源筛选"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                >
                  <option value="all">全部在线源</option>
                  {overview.sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
              <label className="hr-hit-toggle">
                <input
                  type="checkbox"
                  checked={onlyHits}
                  onChange={(e) => setOnlyHits(e.target.checked)}
                />
                仅看关键词命中
              </label>
            </div>
          </div>

          {loading ? (
            <p className="tc-empty" role="status">正在读取热点与数据源状态…</p>
          ) : viewMode === 'live' ? (
            visibleLive.length === 0 ? (
              <div className="hr-empty-box">
                <strong>
                  {onlyHits || query
                    ? '当前筛选条件下暂无匹配热点'
                    : (overview?.summary.failedCount ?? 0) > 0
                      ? '当前启用的在线数据源拉取失败，未能获取新热点'
                      : '尚未拉取在线热点'}
                </strong>
                <p>
                  {(overview?.summary.failedCount ?? 0) > 0
                    ? '请点击上方「管理数据源与诊断」查看每个源的具体失败分类（超时 / DNS / TLS / 策略拦截 / 格式错误），或添加可直连的 RSS / DailyHotApi 数据源。'
                    : '点击「刷新全部源」获取最新条目，或切换至「本地同行资料」结合本账号导入素材开展选题研究。'}
                </p>
                <div className="hr-actions">
                  <StudioButton primary disabled={refreshing} onClick={() => void refreshSources()}>
                    刷新全部源
                  </StudioButton>
                  <StudioButton onClick={() => setShowManager(true)}>查看源诊断</StudioButton>
                </div>
              </div>
            ) : (
              <ul className="hr-list">
                {visibleLive.map((item) => {
                  const matched = hitText(`${item.title} ${item.summary}`);
                  return (
                    <li key={item.id} className="hr-item" data-hit={matched}>
                      <div className="hr-item-body">
                        <div className="hr-item-meta">
                          <span className="hr-rank">#{item.rank}</span>
                          <span className="tc-badge">{item.sourceName}</span>
                          {matched && <span className="tc-badge">命中关键词</span>}
                          {item.stale && <span className="tc-badge" data-warn="true">缓存 · 上次成功</span>}
                          {item.url && <small>{hostOf(item.url)}</small>}
                          {item.publishedAt && <small>{formatStamp(item.publishedAt)}</small>}
                        </div>
                        <h3 className="hr-item-title">{item.title}</h3>
                        {item.summary && <p className="hr-item-summary">{item.summary}</p>}
                      </div>
                      <div className="hr-item-ops">
                        {item.url && (
                          <a className="cs-button" href={item.url} target="_blank" rel="noreferrer">
                            <Icon name="external-link" size={12} />
                            原文
                          </a>
                        )}
                        {accountId ? (
                          <StudioButton
                            primary
                            disabled={creatingTopicId === item.id}
                            onClick={() => void convertLiveToTopic(item)}
                          >
                            <Icon name="plus" size={12} />
                            {creatingTopicId === item.id ? '创建中…' : '转为选题草案'}
                          </StudioButton>
                        ) : (
                          <StudioButton
                            primary
                            onClick={() => void startGeneration({ topicMode: 'fixed', topic: item.title }, item.title)}
                          >
                            <Icon name="pen-line" size={12} />
                            以此题写作
                          </StudioButton>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <div className="hr-peer-wrap">
              <div className="tc-notice">
                本地同行资料来源（非实时全网热度）：以下内容仅来自当前账号已导入并获本地使用授权的同行研究素材，不展示虚构阅读量或实时热度排名。
              </div>
              {visiblePeer.length === 0 ? (
                <div className="hr-empty-box">
                  <strong>{accountId ? '当前账号暂无已导入的同行资料' : '请在右上角选择具体工作账号以查看同行研究资料'}</strong>
                  <p>可在「资料库」导入同行文章素材后，在「同行研究」标注切入问题，再回到此处结合热点统一形成选题草案。</p>
                  <StudioButton onClick={() => navigate({ kind: accountId ? 'peer-research' : 'accounts' })}>
                    {accountId ? '前往同行研究' : '进入账号管理'}
                  </StudioButton>
                </div>
              ) : (
                <ul className="hr-list">
                  {visiblePeer.map((peer) => (
                    <li key={peer.id} className="hr-item" data-hit={hitText(`${peer.title} ${peer.question}`)}>
                      <div className="hr-item-body">
                        <div className="hr-item-meta">
                          <span className="tc-badge">本地同行参考 · 非实时热度</span>
                          {peer.publisher && <small>{peer.publisher}</small>}
                          {peer.date && <small>{peer.date}</small>}
                          {peer.tags.map((tag) => (
                            <span key={tag} className="tc-badge">#{tag}</span>
                          ))}
                        </div>
                        <h3 className="hr-item-title">{peer.title}</h3>
                        {peer.question && <p className="hr-item-summary">研究问题：{peer.question}</p>}
                      </div>
                      <div className="hr-item-ops">
                        <StudioButton onClick={() => navigate({ kind: 'peer-research' })}>查看拆解</StudioButton>
                        <StudioButton
                          primary
                          disabled={creatingTopicId === `peer:${peer.id}`}
                          onClick={() => void convertPeerToTopic(peer)}
                        >
                          <Icon name="plus" size={12} />
                          转为选题草案
                        </StudioButton>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>

        <aside className="hr-card hr-aside" aria-label="选题研究关键词">
          <h2>账号关注关键词</h2>
          <p className="hr-source-desc">
            添加本账号重点关注的行业话题、技术名词或受众痛点，命中的热点会自动高亮标注。
          </p>
          <div className="hr-kw-add">
            <input
              aria-label="新增研究关键词"
              placeholder="输入关键词，回车添加"
              value={keywordDraft}
              onChange={(e) => setKeywordDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addKeyword();
                }
              }}
            />
            <StudioButton primary onClick={addKeyword}>添加</StudioButton>
          </div>
          <div className="hr-kw-tags">
            {keywords.length === 0 ? (
              <span className="hr-source-desc">暂未配置关键词。</span>
            ) : (
              keywords.map((word) => (
                <span key={word} className="hr-kw-chip">
                  {word}
                  <button
                    type="button"
                    aria-label={`删除关键词 ${word}`}
                    onClick={() => void updateKeywords(keywords.filter((k) => k !== word))}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </span>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <main className="cs-home tc-page" aria-label="热点研究">
      <header className="cs-heading tc-heading">
        <div>
          <h1>热点研究与数据源</h1>
          <p>管理多源 RSS、聚合接口与本地同行参考，及时诊断拉取状态并一键转为选题草案。</p>
        </div>
        <div className="tc-actions">
          <StudioButton onClick={() => navigate({ kind: 'topic-center' })}>返回选题中心</StudioButton>
        </div>
      </header>
      {body}
    </main>
  );
}
