import { useEffect, useMemo, useState } from 'react';
import type { ArticleListItem } from '@/shared/contract';
import type { ArticleProgress } from '@/shared/article-progress';
import type { V3SessionSummary } from '@/shared/v3-workflow';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { ImportManuscript } from './ImportManuscript';
import { flushSessionDrafts } from './v3/session-draft';
import { Card, Empty, StudioButton } from './ui';
import './all-articles.css';

type ArticleFilter = 'all' | 'editing' | 'rendered' | 'pushed' | 'failed';
type StepState = 'done' | 'current' | 'pending';

interface ArticleRowView {
  article: ArticleListItem;
  versionNumber: number;
  layoutRevision: number;

  statusBucket: Exclude<ArticleFilter, 'all'>;
  statusLabel: string;
  steps: { label: string; state: StepState; detail?:string }[];
  primaryLabel: string;
  primaryRoute:
    | { kind: 'article'; id: string }
    | { kind: 'visual'; articleId: string }
    | { kind: 'layout'; articleId: string }
    | { kind: 'delivery'; articleId: string };
}

function formatUpdated(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return `今天 ${time}`;
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (
    date.getFullYear() === yest.getFullYear() &&
    date.getMonth() === yest.getMonth() &&
    date.getDate() === yest.getDate()
  ) {
    return `昨天 ${time}`;
  }
  const md = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${md} ${time}`;
}

function deriveProgress(article: ArticleListItem, progress?: ArticleProgress): ArticleRowView {
  const visuals = progress?.visuals, distribution = progress?.distribution;
  const visualDone = !!visuals?.totalSlots && !visuals.stale && visuals.coverReady &&
    visuals.readySlots + visuals.skippedSlots === visuals.totalSlots;
  const exported = distribution?.exportedChannels ?? 0;
  const delivered = progress?.draftReceived || exported > 0;
  const layout = progress?.layoutCurrent;
  const visualLabel = visuals?.started ? `配图 ${visuals.readySlots}/${visuals.totalSlots}` : '配图';
  const row: ArticleRowView = {
    article, versionNumber: progress?.versionNumber ?? 1, layoutRevision: progress?.layoutRevision ?? 0,
    statusBucket:'editing', statusLabel:progress ? '精修中' : '进度未读取',
    primaryLabel:'继续精修', primaryRoute:{kind:'article',id:article.id},
    steps:[
      {label:'正文',state:progress?.hasBody ? 'done' : 'current'},
      {label:visualLabel,state:visualDone ? 'done' : visuals?.started ? 'current' : 'pending',
        detail:visuals?.started ? `已有 ${visuals.readySlots} 张，已跳过 ${visuals.skippedSlots} 处，双封面${visuals.coverReady ? '已齐' : '未齐'}${visuals.stale ? '，插入位置待更新' : ''}` : undefined},
      {label:'排版',state:layout ? 'done' : visualDone || progress?.layoutRevision ? 'current' : 'pending'},
      {label:exported ? `分发 · 已导出 ${exported}` : '分发',state:delivered ? 'done' : distribution?.preparedChannels || layout ? 'current' : 'pending',
        detail:distribution ? `已准备 ${distribution.preparedChannels} 个渠道稿，已导出 ${exported} 个，待更新 ${distribution.staleChannels} 个` : undefined},
    ],
  };
  if (delivered) return {...row,statusBucket:'pushed',statusLabel:progress?.draftReceived ? '已推草稿箱' : '已导出渠道稿',
    primaryLabel:'查看分发结果',primaryRoute:progress?.draftReceived ? {kind:'layout',articleId:article.id} : {kind:'delivery',articleId:article.id}};
  if (article.status==='failed') return {...row,statusBucket:'failed',statusLabel:'生成异常',primaryLabel:'检查并精修'};
  if (visuals?.stale) return {...row,statusLabel:'配图位置待更新',primaryLabel:'继续配图',primaryRoute:{kind:'visual',articleId:article.id}};
  if (layout || distribution?.preparedChannels || distribution?.staleChannels) return {...row,statusBucket:layout ? 'rendered' : 'editing',
    statusLabel:distribution?.staleChannels ? '渠道稿待更新' : distribution?.preparedChannels ? '已准备渠道稿' : '已排版待分发',
    primaryLabel:'去多渠道分发',primaryRoute:{kind:'delivery',articleId:article.id}};
  if (visuals?.started && !visualDone) return {...row,statusLabel:'配图中',
    primaryLabel:'继续配图',primaryRoute:{kind:'visual',articleId:article.id}};
  if (visualDone || progress?.layoutRevision) return {...row,statusLabel:'待公众号排版',primaryLabel:'去排版',primaryRoute:{kind:'layout',articleId:article.id}};
  return row;
}

export function AllArticlesPage() {
  const { snapshot, navigate } = useStore();
  const accounts = useAccountContext();
  const activeAccount = accounts?.directory.accounts.find(
    (a) => a.account_id === accounts.directory.current && a.status === 'active',
  );
  const accountId = activeAccount?.account_id ?? '';
  const strategyRpc = accounts?.strategyRpc;

  const [filter, setFilter] = useState<ArticleFilter>('all');
  const [query, setQuery] = useState('');
  const [progress, setProgress] = useState<{account:string;items:ArticleProgress[]}>();
  const [sessions, setSessions] = useState<{account:string;items:V3SessionSummary[]}>();
  const [issue, setIssue] = useState('');
  const [retry, setRetry] = useState(0);
  const call = strategyRpc?.call;
  useEffect(()=>{
    const refresh=()=>setRetry(value=>value+1);
    window.addEventListener('focus',refresh);
    return ()=>window.removeEventListener('focus',refresh);
  },[]);
  useEffect(() => {
    if (!accountId || !call) return;
    const controller = new AbortController();
    const {signal} = controller;
    setIssue('');
    const failed = (error:unknown) => { if(!signal.aborted)setIssue(error instanceof Error ? error.message : String(error)); };
    void call<{items:ArticleProgress[]}>('articles/progressSummary',{account_id:accountId},signal)
      .then(({items})=>{if(!signal.aborted)setProgress({account:accountId,items});})
      .catch(error=>{if(!signal.aborted)setProgress(undefined);failed(error);});
    void flushSessionDrafts(accountId).catch(failed).then(()=>call<{items:V3SessionSummary[]}>('v3/sessions/list',{account_id:accountId},signal))
      .then(({items})=>{if(!signal.aborted)setSessions({account:accountId,items});})
      .catch(error=>{if(!signal.aborted)setSessions(undefined);failed(error);});
    return () => controller.abort();
  }, [accountId, call, retry]);

  const rows = useMemo(() => {
    const rows = accountId ? (progress?.account===accountId ? progress.items.map(p=>deriveProgress(p.article,p)) : []) :
      (snapshot.status==='ready' ? snapshot.data.articles.map(a=>deriveProgress(a)) : []);
    return rows.sort((a,b)=>b.article.updatedAt.localeCompare(a.article.updatedAt));
  }, [accountId,progress,snapshot]);
  const drafts = sessions?.account===accountId ? sessions.items : [];
  function startNew() { navigate({ kind:'compose', entry:'materials', fresh:true }); }

  const counts = useMemo(
    () => ({
      all: rows.length,
      editing: rows.filter((r) => r.statusBucket === 'editing').length,
      rendered: rows.filter((r) => r.statusBucket === 'rendered').length,
      pushed: rows.filter((r) => r.statusBucket === 'pushed').length,
      failed: rows.filter((r) => r.statusBucket === 'failed').length,
    }),
    [rows],
  );

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (filter !== 'all' && row.statusBucket !== filter) return false;
      if (!term) return true;
      return (
        row.article.title.toLowerCase().includes(term) ||
        row.article.digest.toLowerCase().includes(term) ||
        row.article.slug.toLowerCase().includes(term)
      );
    });
  }, [rows, filter, query]);

  const filterOptions: { id: ArticleFilter; label: string; count: number }[] = [
    { id: 'all', label: '全部', count: counts.all },
    { id: 'editing', label: '精修中', count: counts.editing },
    { id: 'rendered', label: '已排版', count: counts.rendered },
    { id: 'pushed', label: '已分发', count: counts.pushed },
    ...(counts.failed > 0 ? [{ id: 'failed' as const, label: '异常', count: counts.failed }] : []),
  ];

  const subtitle = activeAccount
    ? `${activeAccount.name} · 共 ${rows.length} 篇稿件，按真实制作进度一键续接`
    : `当前工作区 · 共 ${rows.length} 篇稿件`;

  return (
    <main className="cs-home p09-page" aria-label="全部稿件">
      <div className="p09-container">
        <header className="cs-heading p09-head">
          <div>
            <h1>全部稿件</h1>
            <p>{subtitle}</p>
          </div>
          <div className="p09-head-actions">
            <ImportManuscript label="导入已有稿件" />
            <StudioButton primary onClick={startNew}>
              <Icon name="plus" size={16} />新建创作
            </StudioButton>
          </div>
        </header>

        {drafts.map(resumeSession => (
          <section key={resumeSession.sessionId} className="p09-resume-strip" aria-label="继续未完成起稿">
            <div className="p09-resume-left">
              <span className="p09-resume-icon" aria-hidden="true">
                <Icon name="pen-line" size={16} />
              </span>
              <div className="p09-resume-text">
                <div className="p09-resume-top">
                  <span className="p09-resume-tag">未完成起稿</span>
                  <strong className="p09-resume-title">
                    {resumeSession.topic.trim() || '未命名创作会话'}
                  </strong>
                </div>
                <small className="p09-resume-sub">
                  已挂载 {resumeSession.materialCount} 篇参考素材
                  {resumeSession.candidateCount
                    ? ` · 已生成 ${resumeSession.candidateCount} 组候选标题`
                    : resumeSession.entry==='title' ? ' · 已有标题待写正文' : ' · 等待生成标题与正文'}
                </small>
              </div>
            </div>
            <StudioButton
              className="p09-soft-btn"
              onClick={() => navigate({ kind: 'compose', entry: resumeSession.entry, sessionId: resumeSession.sessionId })}
            >
              继续起稿 <Icon name="arrow-right" size={12} />
            </StudioButton>
          </section>
        ))}

        <section className="p09-toolbar" aria-label="筛选与搜索稿件">
          <div className="p09-filters" role="group" aria-label="按制作状态筛选">
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={filter === opt.id ? 'p09-pill active' : 'p09-pill'}
                aria-pressed={filter === opt.id}
                onClick={() => setFilter(opt.id)}
              >
                {opt.label}
                <span>{opt.count}</span>
              </button>
            ))}
          </div>
          <label className="p09-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索全部稿件"
              placeholder="搜索标题或正文摘要…"
            />
          </label>
        </section>

        {issue && <p role="alert">{issue} <StudioButton onClick={()=>setRetry(r=>r+1)}>重新读取</StudioButton></p>}
        {(accountId ? progress?.account!==accountId && !issue : snapshot.status === 'loading') ? (
          <Card title="全部稿件">
            <p role="status" className="p09-empty">正在读取稿件清单…</p>
          </Card>
        ) : issue && !rows.length ? null : rows.length === 0 ? (
          <Card title="还没有稿件">
            <Empty icon="file-text">
              当前账号暂无已保存稿件。可从「新建创作」起稿，或导入本地已有文稿直接精修排版。
            </Empty>
            <div className="p09-empty-actions">
              <StudioButton primary onClick={startNew}>
                <Icon name="plus" size={16} />开始第一篇创作
              </StudioButton>
              <ImportManuscript label="导入已有稿件" />
            </div>
          </Card>
        ) : visible.length === 0 ? (
          <section className="p09-list">
            <p className="p09-empty">当前筛选条件下暂无匹配稿件，可清空关键词或切换状态。</p>
          </section>
        ) : (
          <section className="p09-list" aria-label="稿件清单">
            {visible.map((row) => (
              <article key={row.article.id} className="p09-row">
                <div className="p09-row-main">
                  <div className="p09-row-head">
                    <button
                      type="button"
                      className="p09-row-title"
                      title={row.article.title}
                      onClick={() => navigate({ kind: 'article', id: row.article.id })}
                    >
                      {row.article.title || '未命名稿件'}
                    </button>
                    <span className={`p09-status ${row.statusBucket}`}>{row.statusLabel}</span>
                  </div>
                  <p className="p09-excerpt">
                    {row.article.digest.trim() || '暂无正文摘要，可进入正文编辑器补充导语或继续写作。'}
                  </p>
                  <div className="p09-meta-row">
                    <span>更新于 {formatUpdated(row.article.updatedAt)}</span>
                    <span className="p09-meta-sep" aria-hidden="true">|</span>
                    <span>v{row.versionNumber}</span>
                    <span className="p09-meta-sep" aria-hidden="true">|</span>
                    <span className="p09-steps" aria-label="制作进度">
                      {row.steps.map((step, idx) => (
                        <span key={step.label} className="p09-step-wrap">
                          <span className={`p09-step ${step.state}`} title={step.detail}>
                            <i className="p09-step-dot" aria-hidden="true" />
                            {step.label}
                          </span>
                          {idx < row.steps.length - 1 && (
                            <span className="p09-step-sep" aria-hidden="true">›</span>
                          )}
                        </span>
                      ))}
                    </span>
                  </div>
                </div>

                <div className="p09-row-actions">
                  <StudioButton
                    className="p09-soft-btn"
                    onClick={() => navigate(row.primaryRoute)}
                  >
                    {row.primaryLabel}
                  </StudioButton>
                  <div className="p09-quick-links" aria-label="直达制作环节">
                    <button type="button" className="p09-qlink" onClick={() => navigate({ kind: 'article', id: row.article.id })}>
                      精修
                    </button>
                    <button type="button" className="p09-qlink" onClick={() => navigate({ kind: 'visual', articleId: row.article.id })}>
                      配图
                    </button>
                    <button type="button" className="p09-qlink" onClick={() => navigate({ kind: 'layout', articleId: row.article.id })}>
                      排版
                    </button>
                    <button type="button" className="p09-qlink" onClick={() => navigate({ kind: 'delivery', articleId: row.article.id })}>
                      分发
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </section>
        )}
      </div>
    </main>
  );
}
