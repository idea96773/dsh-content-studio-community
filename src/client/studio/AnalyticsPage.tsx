import { useEffect, useMemo, useRef, useState } from 'react';
import {
  metricNames,
  platformNames,
  platforms,
  type DeliveryList,
  type DeliveryView,
  type FeedbackFields,
  type MetricName,
  type ObservationRow,
  type PerformanceGroup,
  type PerformanceComparison,
  type PerformanceOverview,
  type Platform,
} from '@/shared/delivery';
import { feedbackCsvTemplate, parseFeedbackCsv } from '@/shared/feedback-csv';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { Card, Empty, StudioButton, StudioModal } from './ui';
import './analytics.css';

const ORDERED_PLATFORMS: Platform[] = ['wechat', 'xhs', 'zhihu', 'toutiao'];
const WINDOW_PRESETS = ['发布后 24 小时', '发布后 72 小时', '发布后 7 天'] as const;

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatMonthDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function AnalyticsPage({ articleId }: { articleId?: string }) {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const account = directory.accounts.find((a) => a.account_id === directory.current && a.status === 'active');

  if (!account) {
    return (
      <main className="cs-home p10-page" aria-label="数据复盘">
        <div className="p10-wrap">
          <header className="cs-heading p10-head">
            <div>
              <h1>数据复盘</h1>
              <p>选择工作账号后，查看当前账号的真实运营数据与单篇多渠道表现。</p>
            </div>
          </header>
          <Card title="选择工作账号">
            <Empty icon="users">请先选择工作账号，再查看或登记该账号的实测运营记录。</Empty>
            <div className="p10-empty-actions">
              <StudioButton onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton>
            </div>
          </Card>
        </div>
      </main>
    );
  }

  return (
    <AnalyticsWorkspace
      key={account.account_id}
      accountId={account.account_id}
      accountName={account.name}
      rpc={strategyRpc}
      initialArticleId={articleId}
    />
  );
}

function AnalyticsWorkspace({
  accountId,
  accountName,
  rpc,
  initialArticleId,
}: {
  accountId: string;
  accountName: string;
  rpc: WewriteRpc;
  initialArticleId?: string;
}) {
  const { navigate } = useStore();
  const [platform, setPlatform] = useState<Platform>('wechat');
  const [days, setDays] = useState<30 | 90 | 0>(30);
  const [windowLabel, setWindowLabel] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  const [articles, setArticles] = useState<DeliveryList['items'] | null>(null);
  const [overview, setOverview] = useState<PerformanceOverview | null>(null);
  const available = overview?.groups.filter(group => group.platform === platform) ?? [];
  const report = available.find(group => group.key === windowLabel) ?? available[0];
  const [loadingReport, setLoadingReport] = useState(true);
  const [reportError, setReportError] = useState('');

  const [selectedId, setSelectedId] = useState(initialArticleId ?? '');
  const [articleView, setArticleView] = useState<PerformanceComparison | null>(null);
  const [articleError, setArticleError] = useState('');
  const [loadingArticle, setLoadingArticle] = useState(false);

  const [notice, setNotice] = useState('');
  const [entryModal, setEntryModal] = useState<{ open: boolean; platform?: Platform; articleId?: string }>({ open: false });
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void rpc
      .call<DeliveryList>('delivery/list', { account_id: accountId }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setArticles(res.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setArticles([]);
      });
    return () => controller.abort();
  }, [accountId, rpc, refreshTick]);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingReport(true);
    setReportError('');
    void rpc
      .call<PerformanceOverview>(
        'delivery/performance',
        {
          account_id: accountId,
          platform: 'all', days,
        },
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted) setOverview(res);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setOverview(null);
          setReportError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingReport(false);
      });
    return () => controller.abort();
  }, [accountId, days, refreshTick, rpc]);

  const activeArticleId = useMemo(() => {
    if (report?.rows.length) {
      if (selectedId && report.rows.some((r) => r.articleId === selectedId)) return selectedId;
      return report.rows[0].articleId;
    }
    if (selectedId && articles?.some((a) => a.id === selectedId)) return selectedId;
    return articles?.[0]?.id ?? '';
  }, [report, selectedId, articles]);

  useEffect(() => {
    if (!activeArticleId || !report?.rows.some(row => row.articleId === activeArticleId)) {
      setArticleView(null);
      return;
    }
    const controller = new AbortController();
    setLoadingArticle(true);
    setArticleError('');
    void rpc
      .call<PerformanceComparison>('delivery/performanceCompare', { account_id: accountId, articleId: activeArticleId, days }, controller.signal)
      .then((view) => {
        if (!controller.signal.aborted) setArticleView(view);
      })
      .catch(e => {
        if (!controller.signal.aborted) {
          setArticleView(null);
          setArticleError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingArticle(false);
      });
    return () => controller.abort();
  }, [accountId, activeArticleId, report, days, refreshTick, rpc]);

  const currentGroup = articleView?.groups.find(group => group.key === report?.key);
  const crossChannel = ORDERED_PLATFORMS.flatMap<{platform: Platform; group: PerformanceGroup | null; row: ObservationRow | null}>(p => {
    const groups = articleView?.groups.filter(group => group.platform === p) ?? [];
    return groups.length ? groups.flatMap(group => group.rows.map(row => ({platform:p, group, row})))
      : [{platform:p, group:null, row:null}];
  });
  const windowHistory = crossChannel.filter(item => item.platform === platform && item.row)
    .sort((a,b) => Date.parse(a.row!.observedAt) - Date.parse(b.row!.observedAt));

  const maxReads = useMemo(() => {
    if (!report?.rows.length) return 1;
    return Math.max(...report.rows.map((r) => r.reads ?? 0), 1);
  }, [report]);

  const saveCoverage = report?.saves.reported
    ? `统计窗口：${report.window}` : '暂未登记收藏数';

  const avgReadsText = useMemo(() => {
    if (!report || !report.reads.reported) return '暂未登记阅读数';
    const n = BigInt(report.reads.reported);
    const avg = (BigInt(report.reads.sum) + n / 2n) / n;
    return `单条记录均值 ${avg.toLocaleString('zh-CN')}`;
  }, [report]);

  const canRecord = Boolean(articles && articles.length > 0);

  return (
    <main className="cs-home p10-page" aria-label="数据复盘">
      <div className="p10-wrap">
        <header className="cs-heading p10-head">
          <div>
            <h1>数据复盘</h1>
            <p>{accountName} · 基于已登记的真实运营记录统计，无记录时如实留空</p>
          </div>
          <div className="p10-head-actions">
            <StudioButton disabled={!canRecord} onClick={() => setImportOpen(true)}>
              CSV 批量导入
            </StudioButton>
            <StudioButton
              primary
              disabled={!canRecord}
              onClick={() => setEntryModal({ open: true, platform, articleId: activeArticleId })}
            >
              <Icon name="plus" size={16} />登记运营数据
            </StudioButton>
          </div>
        </header>

        {notice && (
          <div className="p10-notice" role="status">
            {notice}
          </div>
        )}
        {reportError && (
          <div className="p10-alert" role="alert">
            {reportError}
          </div>
        )}

        <section className="p10-bar" aria-label="平台与时间窗口筛选">
          <div className="p10-seg" role="group" aria-label="按平台查看">
            {ORDERED_PLATFORMS.map((p) => (
              <button
                key={p}
                type="button"
                className={platform === p ? 'p10-seg-btn active' : 'p10-seg-btn'}
                aria-pressed={platform === p}
                onClick={() => {
                  setPlatform(p);
                  setWindowLabel('');
                }}
              >
                {platformNames[p]}
              </button>
            ))}
          </div>

          <div className="p10-right-filters">
            <div className="p10-days" role="group" aria-label="统计截止时间范围">
              {([
                [30, '近 30 天'],
                [90, '近 90 天'],
                [0, '全部日期'],
              ] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={days === val ? 'p10-day-btn active' : 'p10-day-btn'}
                  aria-pressed={days === val}
                  onClick={() => {
                    setDays(val);
                    setWindowLabel('');
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              className="p10-window-sel"
              aria-label="统计窗口"
              value={report?.key || ''}
              disabled={!available.length}
              onChange={(e) => setWindowLabel(e.target.value)}
            >
              {!available.length && <option value="">暂无统计窗口</option>}
              {available.map((group) => (
                <option key={group.key} value={group.key}>
                  {group.window} · {group.channel} · {group.basis}
                </option>
              ))}
            </select>
          </div>
        </section>

        {loadingReport ? (
          <Card title="运营数据">
            <p role="status" className="p10-loading">
              正在读取账号真实运营数据…
            </p>
          </Card>
        ) : reportError ? null : !report || report.total === 0 ? (
          <section className="p10-empty-card" aria-label="暂无运营数据">
            <span className="p10-empty-icon" aria-hidden="true">
              <Icon name="history" size={20} />
            </span>
            <h2>{platformNames[platform]} · 当前时间窗口暂无已登记数据</h2>
            <p>
              系统仅统计您真实登记或导入的平台实测记录，不生成估算或模拟经营数据。
              {canRecord
                ? '文章发布后，取得后台阅读/收藏数据即可一键登记。'
                : '请先在创作工作台保存至少一篇稿件，发布后再登记运营数据。'}
            </p>
            <div className="p10-empty-actions">
              {canRecord ? (
                <>
                  <StudioButton
                    primary
                    onClick={() => setEntryModal({ open: true, platform, articleId: activeArticleId })}
                  >
                    登记第一条实测数据
                  </StudioButton>
                  <StudioButton onClick={() => setImportOpen(true)}>CSV 批量导入</StudioButton>
                </>
              ) : (
                <StudioButton primary onClick={() => navigate({ kind: 'compose', entry: 'materials' })}>
                  前往创作工作台
                </StudioButton>
              )}
            </div>
          </section>
        ) : (
          <>
            <section className="p10-kpis" aria-label="核心运营汇总">
              <div className="p10-kpi">
                <div className="p10-kpi-label">
                  <span>已复盘文章</span>
                  <span>{platformNames[platform]}</span>
                </div>
                <div className="p10-kpi-val">
                  {report.articleCount} <small>篇</small>
                </div>
                <div className="p10-kpi-sub">统计窗口：{report.window || '全部窗口'}</div>
              </div>

              <div className="p10-kpi">
                <div className="p10-kpi-label">
                  <span>阅读合计</span>
                  <span>
                    {report.reads.reported} / {report.total} 条记录已登记
                  </span>
                </div>
                <div className="p10-kpi-val">
                  {report.reads.reported ? BigInt(report.reads.sum).toLocaleString('zh-CN') : '未登记'}
                </div>
                <div className="p10-kpi-sub">{avgReadsText}</div>
              </div>

              <div className="p10-kpi">
                <div className="p10-kpi-label">
                  <span>收藏合计</span>
                  <span>
                    {report.saves.reported} / {report.total} 条记录已登记
                  </span>
                </div>
                <div className="p10-kpi-val">
                  {report.saves.reported ? BigInt(report.saves.sum).toLocaleString('zh-CN') : '未登记'}
                </div>
                <div className="p10-kpi-sub">{saveCoverage}</div>
              </div>
            </section>

            <div className="p10-split">
              <section className="p10-card" aria-label="文章表现排行">
                <div className="p10-card-head">
                  <h2>文章表现排行</h2>
                  <small>按阅读量降序 · 点击行查看多渠道对比</small>
                </div>
                <div className="p10-rank-th">
                  <span>#</span>
                  <span>文章与发布日期</span>
                  <span>阅读</span>
                  <span>收藏</span>
                </div>
                {report.rows.map((row, idx) => {
                  const isActive = row.articleId === activeArticleId;
                  const pct = row.reads ? Math.max(6, Math.round((row.reads / maxReads) * 100)) : 0;
                  return (
                    <button
                      type="button"
                      key={row.id}
                      className={isActive ? 'p10-rank-row active' : 'p10-rank-row'}
                      aria-pressed={isActive}
                      onClick={() => setSelectedId(row.articleId)}
                    >
                      <span className={idx < 3 ? 'p10-rank-num top' : 'p10-rank-num'}>
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="p10-rank-main">
                        <strong className="p10-rank-title" title={row.title}>
                          {row.title}
                        </strong>
                        <span className="p10-rank-meta">
                          <span>发布 {formatMonthDay(row.publishedAt)}</span>
                          <span aria-hidden="true">·</span>
                          <span>统计至 {formatMonthDay(row.observedAt)}</span>
                        </span>
                        <span className="p10-bar-track" aria-hidden="true">
                          <span className="p10-bar-fill" style={{ width: `${pct}%` }} />
                        </span>
                      </span>
                      <span className="p10-metric-col">
                        <strong>{row.reads !== undefined ? row.reads.toLocaleString('zh-CN') : '未登记'}</strong>
                        <small>阅读</small>
                      </span>
                      <span className="p10-metric-col">
                        <strong>{row.saves !== undefined ? row.saves.toLocaleString('zh-CN') : '未登记'}</strong>
                        <small>收藏</small>
                      </span>
                    </button>
                  );
                })}
              </section>

              <section className="p10-card" aria-label="单篇多渠道表现对比">
                <div className="p10-card-head">
                  <h2>单篇多渠道实际表现</h2>
                  {activeArticleId && (
                    <button
                      type="button"
                      className="p10-link"
                      onClick={() => setEntryModal({ open: true, platform, articleId: activeArticleId })}
                    >
                      + 补登渠道数据
                    </button>
                  )}
                </div>

                {loadingArticle ? (
                  <p role="status" className="p10-loading">
                    正在读取该篇多渠道记录…
                  </p>
                ) : articleError ? <p role="alert">{articleError}</p> : !articleView || articleView.article.id !== activeArticleId ? (
                  <p className="p10-loading">点击左侧文章查看各渠道实测表现。</p>
                ) : (
                  <div className="p10-detail-body">
                    <div>
                      <h3 className="p10-art-title">{articleView.article.title}</h3>
                      <div className="p10-art-sub">
                        <span>同一母稿在各已发布渠道的实测对照</span>
                        <button
                          type="button"
                          className="p10-link"
                          onClick={() => navigate({ kind: 'article', id: articleView.article.id })}
                        >
                          打开原稿 →
                        </button>
                      </div>
                    </div>

                    <div className="p10-chan-list">
                      {crossChannel.map(({ platform: p, group, row }) =>
                        !row || !group ? (
                          <div key={p} className="p10-chan-card empty-chan">
                            <div className="p10-chan-top">
                              <span className="p10-chan-name muted">{platformNames[p]}</span>
                              <button
                                type="button"
                                className="p10-link"
                                onClick={() => setEntryModal({ open: true, platform: p, articleId: articleView.article.id })}
                              >
                                本时段无记录 · 去登记
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div key={row.id} className="p10-chan-card">
                            <div className="p10-chan-top">
                              <span className="p10-chan-name">{platformNames[p]}</span>
                              <span className="p10-chan-win">{group.window}</span>
                            </div>
                            <div className="p10-art-sub">{group.channel} · {group.basis}{row.source !== group.basis && ' · ' + row.source} · 母稿 {row.sourceVersion.slice(0,8)} · 发布 {formatShortDate(row.publishedAt)} · 统计至 {formatShortDate(row.observedAt)}</div>
                            <div className="p10-chan-metrics">
                              {(['reads', 'saves', 'likes', 'shares', 'impressions', 'follows'] as const).filter(k => k !== 'impressions' && k !== 'follows' || row.metrics[k] !== undefined).map((k) => {
                                const val = row.metrics[k];
                                return (
                                  <div key={k} className="p10-cm">
                                    <span>{metricNames[k]}</span>
                                    <strong className={val === undefined ? 'na' : undefined}>
                                      {val !== undefined ? val.toLocaleString('zh-CN') : '未登记'}
                                    </strong>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ),
                      )}
                    </div>

                    {currentGroup?.change.reads !== undefined && (
                      <div className="p10-art-sub">本篇同渠道、同窗口及口径阅读合计较前 {days} 天变化 {currentGroup.change.reads}%</div>
                    )}
                    {windowHistory.length > 0 && (
                      <div className="p10-win-compare">
                        <h3>同篇各窗口记录（{platformNames[platform]}）</h3>
                        {windowHistory.map(({row, group}) => row && group && (
                          <div key={row.id} className="p10-win-row">
                            <span>
                              <strong>{group.window} · {group.channel} · {group.basis}</strong>{' '}
                              <small>· {formatShortDate(row.observedAt)}</small>
                            </span>
                            <span>
                              阅读{' '}
                              <strong>
                                {row.reads !== undefined
                                  ? row.reads.toLocaleString('zh-CN')
                                  : '未登记'}
                              </strong>{' '}
                              · 收藏{' '}
                              <strong>
                                {row.saves !== undefined
                                  ? row.saves.toLocaleString('zh-CN')
                                  : '未登记'}
                              </strong>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </div>

      {entryModal.open && articles && articles.length > 0 && (
        <QuickFeedbackModal
          accountId={accountId}
          accountName={accountName}
          rpc={rpc}
          articles={articles}
          initialArticleId={entryModal.articleId || activeArticleId || articles[0].id}
          initialPlatform={entryModal.platform ?? platform}
          onClose={() => setEntryModal({ open: false })}
          onSaved={(savedArticleId, savedPlatform) => {
            setEntryModal({ open: false });
            setPlatform(savedPlatform);
            setSelectedId(savedArticleId);
            setWindowLabel('');
            setNotice('运营实测数据已登记，排行与多渠道对照已更新。');
            setRefreshTick((n) => n + 1);
          }}
        />
      )}

      {importOpen && articles && articles.length > 0 && (
        <CsvImportModal
          accountId={accountId}
          rpc={rpc}
          articles={articles}
          initialArticleId={activeArticleId || articles[0].id}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            setImportOpen(false);
            setNotice('CSV 实测数据已导入，相同记录已自动跳过。');
            setRefreshTick((n) => n + 1);
          }}
        />
      )}
    </main>
  );
}

function QuickFeedbackModal({
  accountId,
  accountName,
  rpc,
  articles,
  initialArticleId,
  initialPlatform,
  onClose,
  onSaved,
}: {
  accountId: string;
  accountName: string;
  rpc: WewriteRpc;
  articles: DeliveryList['items'];
  initialArticleId: string;
  initialPlatform: Platform;
  onClose(): void;
  onSaved(articleId: string, platform: Platform): void;
}) {
  const [articleId, setArticleId] = useState(initialArticleId);
  const [platform, setPlatform] = useState<Platform>(initialPlatform);
  const [windowText, setWindowText] = useState<string>('发布后 7 天');
  const [channel, setChannel] = useState(accountName);
  const [metricBasis, setMetricBasis] = useState('');
  const [source, setSource] = useState('平台后台数据概览');
  const [publishedAt, setPublishedAt] = useState(() => toLocalInputValue(new Date(Date.now() - 7 * 86400_000)));
  const [observedAt, setObservedAt] = useState(() => toLocalInputValue(new Date()));
  const [metrics, setMetrics] = useState<Partial<Record<MetricName, string>>>({});
  const [cost, setCost] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const numericMetrics: Partial<Record<MetricName, number>> = {};
    for (const key of Object.keys(metricNames) as MetricName[]) {
      const raw = metrics[key]?.trim();
      if (raw !== undefined && raw !== '') {
        const val = Number(raw);
        if (!Number.isInteger(val) || val < 0) {
          setError(`${metricNames[key]}请填写非负整数。`);
          return;
        }
        numericMetrics[key] = val;
      }
    }
    if (Object.keys(numericMetrics).length === 0) {
      setError('请至少填写一项实测指标（如阅读或收藏）。');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const latest = await rpc.call<DeliveryView>('delivery/read', { account_id: accountId, articleId });
      const fields: FeedbackFields = {
        platform,
        editionId: null,
        channel: channel.trim() || accountName,
        ...(metricBasis.trim() ? {metricBasis: metricBasis.trim()} : {}),
        source: source.trim() || '平台后台数据概览',
        window: windowText.trim() || '发布后 7 天',
        publishedAt: new Date(publishedAt).toISOString(),
        observedAt: new Date(observedAt).toISOString(),
        metrics: numericMetrics,
        ...(cost.trim() ? { cost: Number(cost) } : {}),
        note: note.trim(),
      };
      await rpc.call('delivery/feedback', {
        account_id: accountId,
        articleId,
        revision: latest.revision,
        sourceVersion: latest.sourceVersion,
        fields,
      });
      if (mounted.current) onSaved(articleId, platform);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <StudioModal
      open
      title="登记运营数据"
      closeLabel="关闭"
      className="p10-modal"
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <StudioButton disabled={busy} onClick={onClose}>
            取消
          </StudioButton>
          <StudioButton primary type="submit" form="p10-feedback-form" disabled={busy}>
            {busy ? '正在保存…' : '保存运营记录'}
          </StudioButton>
        </>
      }
    >
      <form id="p10-feedback-form" className="p10-form" onSubmit={(e) => void submit(e)}>
        <label className="p10-field">
          选择文章
          <select value={articleId} disabled={busy} onChange={(e) => setArticleId(e.target.value)}>
            {articles.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
        </label>

        <div className="p10-pair">
          <label className="p10-field">
            发布平台
            <select value={platform} disabled={busy} onChange={(e) => setPlatform(e.target.value as Platform)}>
              {platforms.map((p) => (
                <option key={p} value={p}>
                  {platformNames[p]}
                </option>
              ))}
            </select>
          </label>

          <label className="p10-field">
            统计窗口
            <input
              required
              maxLength={200}
              disabled={busy}
              value={windowText}
              onChange={(e) => setWindowText(e.target.value)}
              placeholder="例如：发布后 7 天"
            />
          </label>
        </div>

        <div className="p10-presets" aria-label="常用统计窗口">
          {WINDOW_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={windowText === preset ? 'p10-preset active' : 'p10-preset'}
              onClick={() => setWindowText(preset)}
            >
              {preset}
            </button>
          ))}
        </div>

        <fieldset className="p10-mfieldset">
          <legend>实测核心指标（未取得可留空，至少填一项）</legend>
          <div className="p10-mgrid">
            {(Object.entries(metricNames) as [MetricName, string][]).map(([key, label]) => (
              <label key={key} className="p10-field">
                {label}
                <input
                  type="number"
                  min="0"
                  step="1"
                  disabled={busy}
                  value={metrics[key] ?? ''}
                  onChange={(e) => setMetrics((prev) => ({ ...prev, [key]: e.target.value }))}
                  placeholder="留空即未登记"
                />
              </label>
            ))}
          </div>
        </fieldset>

        <details className="p10-more-fields">
          <summary>渠道名称、发布与统计时间及备注（已自动填默认值）</summary>
          <div className="p10-more-body">
            <div className="p10-pair">
              <label className="p10-field">
                发布渠道
                <input required maxLength={200} disabled={busy} value={channel} onChange={(e) => setChannel(e.target.value)} />
              </label>
              <label className="p10-field">
                数据来源
                <input required maxLength={200} disabled={busy} value={source} onChange={(e) => setSource(e.target.value)} />
              </label>
            </div>
            <label className="p10-field">指标口径（可选）
              <input maxLength={200} disabled={busy} value={metricBasis} onChange={e => setMetricBasis(e.target.value)} placeholder="例如：按人数去重。留空按数据来源分组" />
            </label>
            <div className="p10-pair">
              <label className="p10-field">
                实际发布时间
                <input required type="datetime-local" disabled={busy} value={publishedAt} onChange={(e) => setPublishedAt(e.target.value)} />
              </label>
              <label className="p10-field">
                数据统计至
                <input required type="datetime-local" disabled={busy} value={observedAt} onChange={(e) => setObservedAt(e.target.value)} />
              </label>
            </div>
            <div className="p10-pair">
              <label className="p10-field">
                推广成本（元，可留空）
                <input type="number" min="0" step="0.01" disabled={busy} value={cost} onChange={(e) => setCost(e.target.value)} />
              </label>
              <label className="p10-field">
                复盘笔记
                <input maxLength={2000} disabled={busy} value={note} onChange={(e) => setNote(e.target.value)} placeholder="如标题或配图观察" />
              </label>
            </div>
          </div>
        </details>

        {error && (
          <div role="alert" className="p10-alert">
            {error}
          </div>
        )}
      </form>
    </StudioModal>
  );
}

function CsvImportModal({
  accountId,
  rpc,
  articles,
  initialArticleId,
  onClose,
  onImported,
}: {
  accountId: string;
  rpc: WewriteRpc;
  articles: DeliveryList['items'];
  initialArticleId: string;
  onClose(): void;
  onImported(): void;
}) {
  const [articleId, setArticleId] = useState(initialArticleId);
  const [rows, setRows] = useState<FeedbackFields[]>([]);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function downloadTemplate() {
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([feedbackCsvTemplate], { type: 'text/csv;charset=utf-8' }));
    a.href = url;
    a.download = '运营数据表头.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleFile(file?: File) {
    setRows([]);
    setFileName('');
    setError('');
    if (!file) return;
    try {
      if (file.size > 1_000_000) throw Error('CSV 最多支持 1 MB');
      const parsed = parseFeedbackCsv(await file.text());
      setFileName(file.name);
      setRows(parsed);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function commit() {
    if (!rows.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const latest = await rpc.call<DeliveryView>('delivery/read', { account_id: accountId, articleId });
      await rpc.call('delivery/importFeedback', {
        account_id: accountId,
        articleId,
        revision: latest.revision,
        sourceVersion: latest.sourceVersion,
        rows,
      });
      onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <StudioModal
      open
      title="CSV 批量导入运营数据"
      closeLabel="关闭"
      className="p10-modal"
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <StudioButton disabled={busy} onClick={onClose}>
            取消
          </StudioButton>
          <StudioButton primary disabled={busy || !rows.length} onClick={() => void commit()}>
            {busy ? '正在导入…' : `确认导入 ${rows.length} 条`}
          </StudioButton>
        </>
      }
    >
      <div className="p10-form">
        <label className="p10-field">
          导入目标文章
          <select value={articleId} disabled={busy} onChange={(e) => setArticleId(e.target.value)}>
            {articles.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
        </label>
        <div>
          <StudioButton onClick={downloadTemplate}>下载 CSV 表头模板</StudioButton>
        </div>
        <label className="p10-field">
          选择 UTF-8 CSV 文件
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void handleFile(f);
            }}
          />
        </label>
        {fileName && (
          <div className="p10-notice">
            已解析 {fileName}，共 {rows.length} 条记录待导入（相同记录将自动跳过）。
          </div>
        )}
        {error && (
          <div role="alert" className="p10-alert">
            {error}
          </div>
        )}
      </div>
    </StudioModal>
  );
}
