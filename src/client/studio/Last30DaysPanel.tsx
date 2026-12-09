import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LAST30DAYS_PLATFORM_LABELS,
  LAST30DAYS_PLATFORMS,
  type Last30DaysDepth,
  type Last30DaysDiagnose,
  type Last30DaysItem,
  type Last30DaysOverview,
  type Last30DaysPlatform,
  type Last30DaysRun,
  type Last30DaysSearchResult,
} from '@/shared/last30days';
import type { TopicCard } from '@/shared/topic-center';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton } from './ui';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function saveLast30Topic(rpc: WewriteRpc, accountId: string, item: {title:string; platformLabel:string; snippet:string; url?:string}) {
  return rpc.call<TopicCard>('topic/save', {
    account_id: accountId,
    id: crypto.randomUUID(),
    revision: 0,
    refs: [],
    titleSourceId: null,
    fields: {
      title: item.title.slice(0, 120),
      readers: '关注近 30 天热点讨论的目标读者',
      angle: [
        `来源：last30days-cn（${item.platformLabel}）`,
        item.snippet ? `摘要：${item.snippet.slice(0, 180)}` : '',
        item.url ? `参考链接：${item.url}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      format: '深度科普解读',
      columnId: '',
      medical: false,
      origin: 'editor',
    },
  });
}

export function Last30DaysPanel({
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
  const [diagnose, setDiagnose] = useState<Last30DaysDiagnose | null>(null);
  const [runs, setRuns] = useState<Last30DaysRun[]>([]);
  const [activeRunId, setActiveRunId] = useState('');
  const [topic, setTopic] = useState('');
  const [depth, setDepth] = useState<Last30DaysDepth>('quick');
  const [selectedPlatforms, setSelectedPlatforms] = useState<Last30DaysPlatform[]>([]);
  const [filterPlatform, setFilterPlatform] = useState<Last30DaysPlatform | 'all'>('all');
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [savingId, setSavingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadAbort = useRef<AbortController | null>(null);

  const loadOverview = useCallback(async () => {
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    setLoading(true);
    setError('');
    try {
      const overview = await rpc.call<Last30DaysOverview>(
        'last30days/overview',
        { account_id: accountId },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDiagnose(overview.diagnose);
      setRuns(overview.runs);
      setActiveRunId((prev) => (prev && overview.runs.some((r) => r.runId === prev) ? prev : overview.runs[0]?.runId ?? ''));
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [accountId, rpc]);

  useEffect(() => {
    void loadOverview();
    return () => loadAbort.current?.abort();
  }, [loadOverview]);

  const activeRun = useMemo(
    () => runs.find((r) => r.runId === activeRunId) ?? runs[0] ?? null,
    [runs, activeRunId],
  );

  const visibleItems = useMemo(() => {
    if (!activeRun) return [];
    if (filterPlatform === 'all') return activeRun.items;
    return activeRun.items.filter((item) => item.platform === filterPlatform);
  }, [activeRun, filterPlatform]);

  const togglePlatform = (platform: Last30DaysPlatform) => {
    setSelectedPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform],
    );
  };

  const handleDiagnose = async (install = false) => {
    if (diagnosing || searching) return;
    setDiagnosing(true);
    setError('');
    try {
      const fresh = await rpc.call<Last30DaysDiagnose>(install ? 'last30days/install' : 'last30days/diagnose', { account_id: accountId });
      setDiagnose(fresh);
      setNotice(
        fresh.installed
          ? fresh.error || `配置诊断完成：${fresh.summary.ok} 项通过，${fresh.summary.warn} 项有提示。`
          : '未检测到本机 last30days-cn Skill，请查看右侧安装指引。',
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDiagnosing(false);
    }
  };

  const handleSearch = async (refresh = false, previous?: Last30DaysRun) => {
    const trimmed = (previous?.topic ?? topic).trim();
    const platforms = previous?.selectedPlatforms ?? selectedPlatforms;
    if (!trimmed) {
      setError('请先输入近 30 天要调研的主题或关键词（例如：独立书店 阅读习惯）。');
      return;
    }
    if (searching) return;
    loadAbort.current?.abort();
    setSearching(true);
    setError('');
    setNotice('');
    try {
      const result = await rpc.call<Last30DaysSearchResult>('last30days/search', {
        account_id: accountId,
        topic: trimmed,
        depth: previous?.depth ?? depth,
        ...(platforms.length ? { platforms } : {}),
        refresh,
      });
      setRuns(result.runs);
      setActiveRunId(result.run.runId);
      setFilterPlatform('all');
      setNotice(
        `调研完成：所选平台返回 ${result.run.items.length} 条线索${result.run.clusters.length ? `，识别 ${result.run.clusters.length} 个跨平台热点` : ''}。`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const handleDeleteRun = async (runId: string) => {
    try {
      const res = await rpc.call<{ deleted: boolean; runs: Last30DaysRun[] }>('last30days/deleteRun', {
        account_id: accountId,
        runId,
      });
      setRuns(res.runs);
      if (activeRunId === runId) setActiveRunId(res.runs[0]?.runId ?? '');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleSaveTopic = async (item: Last30DaysItem | { id: string; title: string; platformLabel: string; snippet: string; url?: string }) => {
    if (savingId) return;
    setSavingId(item.id);
    setError('');
    try {
      const created = await saveLast30Topic(rpc, accountId, item);
      onTopicCreated(created.id, created.fields.title);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingId('');
    }
  };

  return (
    <div className="tc-v33-shell" data-testid="tc-last30days-panel">
      <section className="tc-v33-bar" aria-label="last30days-cn 调研查询">
        <div className="tc-v33-bar__row">
          <input
            type="search"
            className="tc-v33-input"
            data-testid="l30-topic-input"
            aria-label="近 30 天调研主题"
            placeholder="输入近 30 天要研判的主题，例如：独立书店 阅读习惯"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSearch(false);
            }}
          />
          <select
            aria-label="调研深度"
            className="tc-v33-select"
            data-testid="l30-depth-select"
            value={depth}
            onChange={(e) => setDepth(e.target.value as Last30DaysDepth)}
          >
            <option value="quick">快速模式（推荐）</option>
            <option value="standard">标准模式</option>
            <option value="deep">深度模式</option>
          </select>
          <StudioButton
            primary
            data-testid="l30-run-search"
            disabled={searching || diagnose?.installed === false}
            onClick={() => void handleSearch(false)}
          >
            <Icon name={searching ? 'loader-circle' : 'search'} size={16} />
            <span>{searching ? '调研中…' : '开始 30 天调研'}</span>
          </StudioButton>
          <StudioButton
            data-testid="l30-diagnose-btn"
            disabled={diagnosing || searching}
            onClick={() => void handleDiagnose()}
          >
            <Icon name="refresh-cw" size={16} />
            <span>{diagnosing ? '诊断中…' : '环境诊断'}</span>
          </StudioButton>
        </div>

        <div className="tc-v33-platforms" role="group" aria-label="选择中文检索平台（默认全平台）">
          <span className="tc-v33-platforms__label">检索平台（不选默认全部）：</span>
          {LAST30DAYS_PLATFORMS.map((p) => {
            const active = selectedPlatforms.includes(p);
            return (
              <button
                key={p}
                type="button"
                className="tc-v33-chip"
                data-testid={`l30-platform-${p}`}
                aria-pressed={active}
                onClick={() => togglePlatform(p)}
              >
                {LAST30DAYS_PLATFORM_LABELS[p]}
              </button>
            );
          })}
        </div>
      </section>

      {error ? (
        <div className="tc-error" role="alert" data-testid="l30-error">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="tc-notice" role="status" data-testid="l30-notice">
          {notice}
        </div>
      ) : null}

      <div className="tc-v33-grid">
        <section className="tc-v33-main" aria-label="近 30 天跨平台调研结果">
          {loading && !activeRun ? (
            <p className="tc-empty">正在检测本机 last30days-cn Skill 并读取历史调研…</p>
          ) : !activeRun ? (
            <div className="tc-paper tc-v33-empty-box">
              <h3>开始近 30 天中文平台趋势研判</h3>
              <p>
                复用本机 <code>last30days-cn</code> Skill 查询所选中文平台的公开线索。平台是否返回内容，请查看本次结果。
              </p>
            </div>
          ) : (
            <>
              <div className="tc-paper tc-v33-run-head">
                <div>
                  <strong className="tc-v33-run-title">调研主题：{activeRun.topic}</strong>
                  <div className="tc-v33-run-meta">
                    <span>时间范围：{activeRun.rangeFrom || '近 30 天'} 至 {activeRun.rangeTo || '最新'}</span>
                    <span>共 {activeRun.items.length} 条结果</span>
                    <span>耗时 {(activeRun.elapsedMs / 1000).toFixed(1)}s</span>
                    {activeRun.fromCache ? <span>命中缓存</span> : null}
                  </div>
                </div>
                <StudioButton
                  disabled={searching}
                  onClick={() => {
                    setTopic(activeRun.topic);
                    setSelectedPlatforms(activeRun.selectedPlatforms);
                    setDepth(activeRun.depth);
                    void handleSearch(true,activeRun);
                  }}
                >
                  忽略缓存重跑
                </StudioButton>
              </div>

              {activeRun.clusters.length > 0 ? (
                <div className="tc-paper tc-v33-clusters" data-testid="l30-clusters">
                  <header className="tc-v33-subhead">
                    <h3>跨平台聚合热点</h3>
                    <small>{activeRun.clusters.length} 组共识话题</small>
                  </header>
                  <div className="tc-v33-cluster-list">
                    {activeRun.clusters.map((cluster, idx) => (
                      <article key={idx} className="tc-v33-cluster-card">
                        <div className="tc-v33-cluster-top">
                          <strong>{cluster.title}</strong>
                          <span className="tc-badge">{cluster.platforms.map((p) => LAST30DAYS_PLATFORM_LABELS[p]).join(' · ') || `${cluster.count} 条`}</span>
                        </div>
                        {cluster.summary ? <p>{cluster.summary}</p> : null}
                        <div className="tc-v33-item-actions">
                          <StudioButton
                            onClick={() =>
                              void handleSaveTopic({
                                id: `cluster_${idx}`,
                                title: cluster.title,
                                platformLabel: cluster.platforms.map((p) => LAST30DAYS_PLATFORM_LABELS[p]).join('/') || '跨平台聚合',
                                snippet: cluster.summary,
                                url: cluster.sampleUrls[0],
                              })
                            }
                          >
                            加入选题池
                          </StudioButton>
                          <StudioButton primary onClick={() => onSendToCompose(cluster.title)}>
                            带入工作台生成标题
                          </StudioButton>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="tc-v33-filter-bar" role="group" aria-label="按平台筛选当前调研结果">
                <button
                  type="button"
                  className="tc-v33-chip"
                  aria-pressed={filterPlatform === 'all'}
                  onClick={() => setFilterPlatform('all')}
                >
                  全部 ({activeRun.items.length})
                </button>
                {activeRun.platformStatuses
                  .filter((st) => activeRun.selectedPlatforms.includes(st.platform))
                  .map((st) => (
                    <button
                      key={st.platform}
                      type="button"
                      className="tc-v33-chip"
                      aria-pressed={filterPlatform === st.platform}
                      title={st.error ?? undefined}
                      onClick={() => setFilterPlatform(st.platform)}
                    >
                      {st.label} ({st.itemCount}){st.error ? ' · 异常' : ''}
                    </button>
                  ))}
              </div>

              {visibleItems.length === 0 ? (
                <p className="tc-paper tc-empty">{activeRun.platformStatuses.find(st=>st.platform===filterPlatform)?.error || '本次未返回可展示的线索，具体原因以上游响应和平台状态为准。'}</p>
              ) : (
                <div className="tc-v33-item-list" data-testid="l30-items-list">
                  {visibleItems.map((item) => (
                    <article key={`${item.platform}-${item.id}`} className="tc-paper tc-v33-item-card" data-testid="l30-item-card">
                      <div className="tc-v33-item-meta">
                        <span className="tc-badge">{item.platformLabel}</span>
                        {item.author ? <span>{item.author}</span> : null}
                        {/bing兜底/i.test(item.whyRelevant) ? <span>必应检索线索</span> :
                          /site-search-fallback/.test(item.whyRelevant) ? <span>公开搜索线索</span> : null}
                        <span>{item.date || '发布日期未知'}</span>
                        {item.engagementText ? <span>{item.engagementText}</span> : null}
                        {item.score > 0 ? <span className="tc-v33-score">综合评分 {item.score}</span> : null}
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
                      {item.snippet ? <p className="tc-v33-item-snippet">{item.snippet}</p> : null}
                      <div className="tc-v33-item-actions">
                        <StudioButton
                          data-testid={`l30-save-topic-${item.id}`}
                          disabled={savingId === item.id}
                          onClick={() => void handleSaveTopic(item)}
                        >
                          {savingId === item.id ? '写入中…' : '加入选题池'}
                        </StudioButton>
                        <StudioButton
                          primary
                          data-testid={`l30-compose-${item.id}`}
                          onClick={() => onSendToCompose(item.title)}
                        >
                          带入工作台生成标题
                        </StudioButton>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </section>

        <aside className="tc-v33-rail" aria-label="last30days 诊断与历史记录">
          <section className="tc-paper tc-v33-rail-card" data-testid="l30-diagnose-card">
            <header className="tc-v33-subhead">
              <h3>last30days-cn 通道状态</h3>
              <span className="tc-badge" data-warn={diagnose && !diagnose.installed ? 'true' : undefined}>
                {!diagnose
                  ? loading
                    ? '检测中…'
                    : '未检测'
                  : diagnose.installed
                    ? diagnose.error ? '诊断失败' : `配置 ${diagnose.summary.ok}/${diagnose.sources.length}`
                    : diagnose.error ? '路径错误' : '未安装'}
              </span>
            </header>
            {diagnose?.sources.length ? (
              <ul className="tc-v33-diag-list">
                {diagnose.sources.map((src) => (
                  <li key={src.source}>
                    <span>{src.label}</span>
                    <small className={src.status === 'ok' ? 'tc-v33-ok' : 'tc-v33-warn'}>
                      {src.status === 'ok' ? '配置就绪' : src.available ? '公开兜底' : '需配置'}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tc-muted">
                {diagnose?.error || diagnose?.notes[0] || '点击上方「环境诊断」检测本机 last30days-cn Skill 状态。'}
              </p>
            )}
            {diagnose?.installed === false && <p className="tc-muted">
              安装内置中文检索工具到此 Harness，使用本机 Python 3.10 或更高版本。
              <StudioButton disabled={diagnosing || searching} onClick={() => void handleDiagnose(true)}>安装并检测</StudioButton>
            </p>}
          </section>

          <section className="tc-paper tc-v33-rail-card" data-testid="l30-history-card">
            <header className="tc-v33-subhead">
              <h3>近期调研记录</h3>
              <small>{runs.length} 条</small>
            </header>
            {runs.length === 0 ? (
              <p className="tc-muted">暂无历史记录，发起调研后将按当前账号独立归档。</p>
            ) : (
              <ul className="tc-v33-history-list">
                {runs.map((run) => (
                  <li key={run.runId} className={run.runId === activeRun?.runId ? 'is-active' : undefined}>
                    <button
                      type="button"
                      className="tc-v33-history-btn"
                      onClick={() => {
                        setActiveRunId(run.runId);
                        setFilterPlatform('all');
                      }}
                    >
                      <strong>{run.topic}</strong>
                      <small>{run.items.length} 条 · {run.rangeTo || run.generatedAt.slice(0, 10)}</small>
                    </button>
                    <button
                      type="button"
                      className="tc-v33-del-btn"
                      aria-label={`删除调研记录 ${run.topic}`}
                      onClick={() => void handleDeleteRun(run.runId)}
                    >
                      <Icon name="x" size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
