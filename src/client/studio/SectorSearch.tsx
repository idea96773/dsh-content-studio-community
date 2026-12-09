import { useEffect, useState } from 'react';
import { platforms, sorts, type SectorQuery } from '../../shared/sector-discovery';
import type { SectorProfile } from '../../shared/sector-profile';
import type { SectorResults } from '../../shared/sector-results';
import type { WewriteRpc } from '../lib/rpc';
import { SectorResultActions } from './SectorResultActions';
import { StudioButton } from './ui';

type Mode = 'recent' | 'needs' | 'custom';
const labels = {
  relevance: '相关性',
  votes: '赞同数',
  comments: '评论数',
  edited: '编辑时间',
  created: '创建时间',
};
const hosts = ['全部来源', '今日头条', '腾讯新闻', '搜狐', '网易', '百度健康', '丁香园'];
const MODES: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: 'needs', label: '读者需求发现' },
  { id: 'recent', label: '近期行业动态' },
  { id: 'custom', label: '自定义专题研究' },
];

function defaults(mode: Mode, p: SectorProfile): SectorQuery {
  const source = mode === 'custom' ? p.source : mode === 'recent' ? 'global_search' : 'zhihu_search';
  const sort = source === 'global_search' ? 'relevance' : p.sort;
  return {
    source,
    query: p.core[0] ?? '',
    host: 'all',
    days: !['created', 'relevance'].includes(sort)
      ? 0
      : mode === 'recent' && p.source !== 'global_search'
        ? 7
        : p.days,
    sort,
    count: 5,
  };
}

export function SectorSearch({
  rpc,
  accountId,
  profile,
  configured,
  onOpenProfile,
  onTopicCreated,
}: {
  rpc: WewriteRpc;
  accountId: string;
  profile: SectorProfile;
  configured?: boolean | null;
  onOpenProfile?: () => void;
  onTopicCreated?: (id: string, title: string) => void;
}) {
  const [mode, setMode] = useState<Mode>(profile.source === 'global_search' ? 'recent' : 'needs');
  const [q, setQ] = useState(() => defaults(profile.source === 'global_search' ? 'recent' : 'needs', profile));
  const [samples, setSamples] = useState<{
    question: string;
    rows: { summary: string; url: string }[];
  } | null>(null);
  const [exclusive, setExclusive] = useState(false);
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SectorResults | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());
  const [message, notify] = useState('');
  const [messageKind, setMessageKind] = useState<'info' | 'warn' | 'err'>('info');

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(
      () => {
        setSamples(null);
        setResult(null);
        setMessageKind('warn');
        notify('临时检索结果已到期，已自动清空内存展示；已加入选题池的记录不受影响，如需继续研究请重新检索。');
      },
      Math.max(0, result.expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [result]);

  function change(m: Mode) {
    setSamples(null);
    setMode(m);
    setQ(defaults(m, profile));
    setResult(null);
    notify('');
    setMessageKind('info');
  }

  async function search() {
    setSamples(null);
    setBusy(true);
    notify('');
    setMessageKind('info');
    setResult(null);
    try {
      const response = await rpc.call<SectorResults>('sector/search', {
        account_id: accountId,
        query: q,
        exclusive,
        displayAuthorized: rights,
      });
      const matches = response.items.every((row) => {
        const host = new URL(row.url).hostname;
        return (
          host === row.host &&
          (q.host === 'all' || q.host === host || (q.host === 'toutiao.com' && host === 'www.toutiao.com'))
        );
      });
      if (!matches) throw Error('返回链接域名与本次条件不一致');
      if (Date.now() >= response.expires) throw Error('本次结果已过期，请重新检索');
      setResult(response);
    } catch (e) {
      setMessageKind('err');
      notify(e instanceof Error ? e.message : '检索失败');
    } finally {
      setBusy(false);
    }
  }

  async function answers(id: string) {
    setBusy(true);
    setMessageKind('info');
    try {
      const data = await rpc.call<{
        returned: number;
        total: number | null;
        pending: boolean;
        question: string;
        samples: { summary: string; url: string }[];
      }>('sector/answers', { account_id: accountId, id, exclusive, displayAuthorized: rights });
      if (!result || Date.now() >= result.expires) throw Error('本次结果已过期，请重新检索');
      setSamples({ question: data.question, rows: data.samples });
      notify(
        '问题回答本页返回 ' +
          data.returned +
          ' 条，总回答数 ' +
          (data.total ?? '未知') +
          (data.pending ? '，额度待对账' : ''),
      );
    } catch (e) {
      setMessageKind('err');
      notify(e instanceof Error ? e.message : '问题研究失败');
    } finally {
      setBusy(false);
    }
  }

  const groups = new Map<string, SectorResults['items']>();
  for (const row of result?.items ?? []) {
    const key = row.question ?? row.id;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  const maxCount = q.source === 'global_search' ? 20 : 10;
  const budgetZero = profile.budget <= 0;
  const searchDisabled =
    busy ||
    !rights ||
    !exclusive ||
    !q.query.trim() ||
    q.count < 1 ||
    q.count > maxCount;

  return (
    <div className="sd-wrap">
      {/* Unified Search Command Card */}
      <section className="sd-card" aria-label="主动检索">
        <div className="sd-hub-top">
          <div className="sd-mode-seg" role="group" aria-label="检索模式">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={mode === m.id}
                disabled={busy}
                onClick={() => change(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="sd-hub-meta">
            <span className={budgetZero ? 'sd-badge sd-badge--warn' : 'sd-badge sd-badge--tint'}>
              每日软预算 {profile.budget} 次{budgetZero ? '（仅查看）' : ''}
            </span>
            {onOpenProfile && (
              <StudioButton onClick={onOpenProfile}>赛道词库与预算</StudioButton>
            )}
          </div>
        </div>

        <fieldset className="sd-fieldset" disabled={busy}>
          <div className="sd-search-row">
            <input
              className="sd-search-input"
              aria-label="检索词"
              list="sector-terms"
              maxLength={128}
              placeholder="输入检索词，或点击下方赛道关注词一键填入"
              value={q.query}
              onChange={(e) => setQ({ ...q, query: e.target.value })}
            />
            <datalist id="sector-terms">
              {[...new Set([...profile.core, ...profile.longTail, ...profile.aliases])].map((w) => (
                <option key={w}>{w}</option>
              ))}
            </datalist>
            <StudioButton
              primary
              className="sd-search-btn"
              disabled={searchDisabled}
              onClick={() => void search()}
            >
              {busy ? '请求中…' : '开始检索'}
            </StudioButton>
          </div>

          {/* Quick Keyword Chips derived strictly from saved SectorProfile */}
          {(profile.core.length > 0 || profile.longTail.length > 0) && (
            <div className="sd-kw-strip" aria-label="赛道关注词快捷填入">
              <span className="sd-kw-label">赛道关注词：</span>
              {profile.core.map((word) => (
                <button
                  key={'core-' + word}
                  type="button"
                  className="sd-kw-chip"
                  aria-pressed={q.query.trim() === word}
                  onClick={() => setQ({ ...q, query: word })}
                >
                  {word}
                </button>
              ))}
              {profile.longTail.map((word) => (
                <button
                  key={'lt-' + word}
                  type="button"
                  className="sd-kw-chip sd-kw-chip--longtail"
                  aria-pressed={q.query.trim() === word}
                  onClick={() => setQ({ ...q, query: word })}
                >
                  {word}
                </button>
              ))}
            </div>
          )}

          {/* Compact Filter Strip */}
          <div className="sd-filter-strip">
            <label className="sd-filter-field">
              <span>数据来源</span>
              <select
                disabled={mode !== 'custom'}
                value={q.source}
                onChange={(e) =>
                  setQ({
                    ...q,
                    source: e.target.value as SectorQuery['source'],
                    host: 'all',
                    sort: 'relevance',
                    count: 5,
                  })
                }
              >
                <option value="global_search">知乎全网搜索</option>
                <option value="zhihu_search">知乎站内搜索</option>
              </select>
            </label>

            {q.source === 'global_search' ? (
              <label className="sd-filter-field">
                <span>定向平台</span>
                <select
                  value={platforms.some((h) => h === q.host) ? q.host : 'custom'}
                  onChange={(e) => setQ({ ...q, host: e.target.value === 'custom' ? '' : e.target.value })}
                >
                  {platforms.map((v, i) => (
                    <option key={v} value={v}>
                      {hosts[i]}
                    </option>
                  ))}
                  {mode === 'custom' && <option value="custom">自定公网域名</option>}
                </select>
              </label>
            ) : (
              <label className="sd-filter-field">
                <span>站内排序</span>
                <select
                  value={q.sort}
                  onChange={(e) =>
                    setQ({
                      ...q,
                      sort: e.target.value as SectorQuery['sort'],
                      days: ['relevance', 'created'].includes(e.target.value) ? q.days : 0,
                    })
                  }
                >
                  {sorts.map((v) => (
                    <option key={v} value={v}>
                      {labels[v]}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {mode === 'custom' && q.source === 'global_search' && !platforms.some((h) => h === q.host) && (
              <label className="sd-filter-field">
                <span>公开来源域名</span>
                <input
                  type="text"
                  value={q.host}
                  placeholder="news.example.com"
                  onChange={(e) => setQ({ ...q, host: e.target.value.trim().toLowerCase() })}
                />
              </label>
            )}

            <label className="sd-filter-field">
              <span>{q.source === 'global_search' ? '发布时间条件' : '创建时间条件'}</span>
              <select
                value={q.days}
                disabled={!['relevance', 'created'].includes(q.sort)}
                onChange={(e) => setQ({ ...q, days: Number(e.target.value) as SectorQuery['days'] })}
              >
                {![0, 7, 30].includes(q.days) && <option value={q.days}>近{q.days}天</option>}
                <option value="0">不限时间</option>
                <option value="7">近7天</option>
                <option value="30">近30天</option>
              </select>
            </label>

            {mode === 'custom' && ['created', 'relevance'].includes(q.sort) && (
              <label className="sd-filter-field">
                <span>自定义天数（0 不限）</span>
                <input
                  type="number"
                  min="0"
                  max="365"
                  value={q.days}
                  onChange={(e) => setQ({ ...q, days: Number(e.target.value) })}
                />
              </label>
            )}

            <label className="sd-filter-field">
              <span>结果上限（1–{maxCount}）</span>
              <input
                type="number"
                min="1"
                max={maxCount}
                value={q.count}
                onChange={(e) => setQ({ ...q, count: Number(e.target.value) })}
              />
            </label>
          </div>

          {/* B-01 Compliant Explicit Dual-Declaration Box (never pre-checked, never persisted) */}
          <div className="sd-consent-box" role="group" aria-label="本次检索合规确认">
            <div className="sd-consent-head">
              <span>检索前请确认以下两项许可与额度声明（本批次按逐次显式确认执行）</span>
              <span className={exclusive && rights ? 'sd-badge sd-badge--ok' : 'sd-badge sd-badge--warn'}>
                {exclusive && rights ? '已确认，可发起检索' : '待勾选两项声明'}
              </span>
            </div>
            <label className="sd-check-row">
              <input
                type="checkbox"
                checked={exclusive}
                onChange={(e) => setExclusive(e.target.checked)}
              />
              <span>
                我确认该开发账户仅有一个适用免费额度池组，本次使用期间由本宿主独占，包括其他密钥和客户端
              </span>
            </label>
            <label className="sd-check-row">
              <input
                type="checkbox"
                checked={rights}
                onChange={(e) => {
                  setRights(e.target.checked);
                  if (!e.target.checked) {
                    setResult(null);
                    setSamples(null);
                  }
                }}
              />
              <span>当前账号协议允许本次在工作台临时显示标题与摘要</span>
            </label>
          </div>
        </fieldset>
      </section>

      {/* Status / Error / Expired Feedback Banner */}
      {message && (
        <div
          role="status"
          className={
            messageKind === 'err'
              ? 'sd-callout sd-callout--err'
              : messageKind === 'warn'
                ? 'sd-callout sd-callout--warn'
                : 'sd-callout sd-callout--ok'
          }
        >
          <span>{message}</span>
        </div>
      )}

      {/* Two-Column Results & Context Workspace */}
      <div className="sd-grid">
        <div className="sd-results-col">
          {result ? (
            <>
              <div className="sd-results-bar">
                <h3>本次检索线索</h3>
                <div className="sd-hub-meta">
                  <span className="sd-badge sd-badge--ok" role="status">
                    接口返回 {result.returned} 条 · 当前可研究 {result.items.length} 条
                  </span>
                  {result.pending && (
                    <span className="sd-badge sd-badge--warn">免费额度待对账</span>
                  )}
                </div>
              </div>

              {result.items.length === 0 && (
                <div className="sd-empty-box">
                  <h3>本次没有可展示的线索</h3>
                  <p>
                    接口返回的条目未命中当前账号配置的关键词或未通过外链安全检查。可尝试调整检索词、同义词或时间条件后重试。
                  </p>
                </div>
              )}

              {Array.from(groups, ([k, items]) => (
                <section className="sd-group" key={k}>
                  {items[0].question && (
                    <div className="sd-group-head">
                      <span>同一知乎问题 · 聚合 {items.length} 条线索</span>
                      <StudioButton
                        disabled={busy || !exclusive || !rights}
                        onClick={() => void answers(items[0].id)}
                      >
                        查询问题回答
                      </StudioButton>
                    </div>
                  )}
                  {samples?.question === k && (
                    <div className="sd-answers-box">
                      <strong style={{ fontSize: '12.5px' }}>同题回答摘要（仅内存临时展示）</strong>
                      <ul className="sd-answers-list">
                        {samples.rows.map((s) => (
                          <li key={s.url}>{s.summary}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {items.map((row) => {
                    const hasMetrics = row.votes !== null || row.comments !== null;
                    return (
                      <article
                        className="sd-clue-card"
                        key={row.id}
                        data-added={addedIds.has(row.id) ? 'true' : undefined}
                      >
                        <div className="sd-clue-meta">
                          <span className="sd-badge sd-badge--neutral">{row.kind || '线索'}</span>
                          <span className="sd-clue-host">{row.host}</span>
                          <span>
                            ·{' '}
                            {row.period
                              ? `命中近 ${row.period} 天${row.source === 'global_search' ? '发布' : '创建'}条件`
                              : '不限时间'}
                          </span>
                          {hasMetrics ? (
                            <span className="sd-badge sd-badge--tint">
                              赞同 {row.votes ?? '未知'} · 评论 {row.comments ?? '未知'}
                            </span>
                          ) : (
                            <span
                              className="sd-badge sd-badge--neutral"
                              title="当前接口不返回阅读、收藏与回答总量"
                            >
                              互动数未公开
                            </span>
                          )}
                          {row.risk.length > 0 && (
                            <span className="sd-badge sd-badge--warn">
                              风险词预警：{row.risk.join('、')}
                            </span>
                          )}
                        </div>

                        <h4 className="sd-clue-title">{row.title}</h4>
                        <p className="sd-clue-snippet">{row.summary ?? '摘要未知'}</p>

                        <details className="sd-clue-timestamps">
                          <summary>时间与来源明细</summary>
                          <p>
                            创建 {row.created ?? '未知'} · 发布 {row.published ?? '未知'} · 编辑{' '}
                            {row.edited ?? '未知'} · 采集 {row.observed} · 阅读/收藏/回答总量未知
                          </p>
                        </details>

                        <SectorResultActions
                          rpc={rpc}
                          accountId={accountId}
                          row={row}
                          onTopicCreated={onTopicCreated}
                          onAddedChange={(isAdded) => {
                            if (!isAdded) return;
                            setAddedIds((prev) => new Set(prev).add(row.id));
                          }}
                          remove={() =>
                            setResult(
                              (prev) => prev && { ...prev, items: prev.items.filter((r) => r.id !== row.id) },
                            )
                          }
                        />
                      </article>
                    );
                  })}
                </section>
              ))}
            </>
          ) : (
            <div className="sd-empty-box">
              <h3>{configured === false ? '请先配置知乎访问凭据' : '准备就绪，可发起主动检索'}</h3>
              <p>
                {configured === false
                  ? '完成「模型与设置 → 热点数据源」中的知乎开放平台凭据配置后，勾选两项声明即可发起赛道检索。'
                  : '点击上方赛道关注词或输入检索词，勾选两项合规声明后点击「开始检索」获取本次临时线索。'}
              </p>
            </div>
          )}
        </div>

        {/* Right Context & Filter Diagnostics Rail */}
        <aside className="sd-side-col" aria-label="赛道画像与规则说明">
          <div className="sd-card">
            <div className="sd-card-head">
              <h3>当前赛道配置</h3>
              {onOpenProfile && <StudioButton onClick={onOpenProfile}>调整</StudioButton>}
            </div>
            <div className="sd-kv-list">
              <div className="sd-kv-row">
                <span>赛道名称</span>
                <strong>{profile.name}</strong>
              </div>
              <div className="sd-kv-row">
                <span>核心 / 长尾词</span>
                <strong>
                  {profile.core.length} 核心 · {profile.longTail.length} 长尾
                </strong>
              </div>
              <div className="sd-kv-row">
                <span>风险标记词</span>
                <strong>{profile.risk.length ? profile.risk.join('、') : '未设置'}</strong>
              </div>
              <div className="sd-kv-row">
                <span>每日软预算</span>
                <strong>{profile.budget} 次 / 天</strong>
              </div>
            </div>
          </div>

          {result && (
            <div className="sd-card">
              <div className="sd-card-head">
                <h3>本次规则过滤摘要</h3>
                <span className="sd-badge sd-badge--neutral">
                  过滤 {Object.values(result.excluded).reduce((a, b) => a + b, 0)} 条
                </span>
              </div>
              <div className="sd-kv-list">
                {Object.entries(result.excluded).length === 0 ? (
                  <p style={{ margin: 0, fontSize: '12px', color: 'var(--cs-muted)' }}>
                    本次返回结果均已通过关键词与链接安全规则。
                  </p>
                ) : (
                  Object.entries(result.excluded).map(([label, n]) => (
                    <div className="sd-kv-row" key={label}>
                      <span>{label}</span>
                      <strong>{n} 条</strong>
                    </div>
                  ))
                )}
              </div>
              {result.omittedSamples.length > 0 && (
                <details className="sd-clue-timestamps">
                  <summary>人工抽查未命中词的标题（最多 3 条）</summary>
                  {result.omittedSamples.map((s, i) => (
                    <p key={i}>
                      {s.title} · {s.reason}
                    </p>
                  ))}
                </details>
              )}
            </div>
          )}

          <div className="sd-card">
            <div className="sd-card-head">
              <h3>数据权限与安全边界</h3>
              <span className="sd-badge sd-badge--ok">合规运行</span>
            </div>
            <ul className="sd-notes">
              <li>标题与摘要仅在工作台内存中临时展示 10 分钟，不落库、不自动抓取原文正文。</li>
              <li>仅在您主动提交「加入选题池」后，在本机保存来源链接、自拟题名与研究状态。</li>
              <li>涉及医学事实与结论的内容须核读原文并经后续服务端医学审核门禁校验。</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
