import { useState } from 'react';
import { launchOptions, type LaunchArticle, type LaunchPlan } from '@/shared/launch-plan';
import { LAUNCH_TEMPLATES } from '@/shared/launch-templates';
import type { Strategy } from '@/shared/strategy';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { Card, Empty, StudioButton } from './ui';
import { Icon } from '../components/Icon';
import { PlanningTabs } from './PlanningTabs';
import { StrategyAssistantPanel } from './StrategyAssistantPanel';
import type { PlanningFocusTarget } from './planning-prompts';
import { Order, move } from './StrategyDialogs';
import { ArticleEditor, PlanGenerator, PlanHistory, statusLabels } from './LaunchDialogs';
import { useLaunchEditor } from './useLaunchEditor';
import './strategy.css';
import './launch.css';

const colors = ['#19704e', '#98b986', '#83a8c4', '#dcb45f', '#a89bc6', '#84bab0'];

function PlanSettings({ plan, change }: { plan: LaunchPlan; change(plan: LaunchPlan): void }) {
  return <Card title="计划设置"><div className="lp-settings">
    <label>计划周期<select value={plan.cycleDays} onChange={e => change({ ...plan, cycleDays: Number(e.target.value) as LaunchPlan['cycleDays'] })}>
      {[7, 14, 30, 90].map(v => <option value={v} key={v}>{v} 天</option>)}
    </select></label>
    <label>开始日期<input type="date" value={plan.startDate} onChange={e => change({ ...plan, startDate: e.target.value })} /></label>
    <label>计划篇数<input type="number" min={1} max={180} value={plan.articleCount || ''} onChange={e => change({ ...plan, articleCount: Number(e.target.value) })} /></label>
    <label>每周篇数<input type="number" min={1} max={21} value={plan.weeklyFrequency || ''} onChange={e => change({ ...plan, weeklyFrequency: Number(e.target.value) })} /></label>
    <label className="lp-stages">起号阶段（顿号分隔）<input value={plan.stages.join('、')} onChange={e => change({ ...plan, stages: e.target.value.split('、') })} /></label>
    <label className="lp-wide">起号目标<input value={plan.goal} maxLength={2000} onChange={e => change({ ...plan, goal: e.target.value })} /></label>
    <label className="lp-wide">执行说明<textarea rows={2} maxLength={3000} value={plan.instructions} onChange={e => change({ ...plan, instructions: e.target.value })} /></label>
  </div></Card>;
}

function Distribution({ plan, strategy }: { plan: LaunchPlan; strategy: Strategy }) {
  const total = plan.articles.length;
  const counts = new Map<string, number>();
  for (const row of plan.articles) counts.set(row.axisId, (counts.get(row.axisId) ?? 0) + 1);
  const axes = strategy.axes.filter(a => a.active);
  const missing = total - axes.reduce((sum, axis) => sum + (counts.get(axis.id) ?? 0), 0);
  return <Card title="主轴分配"><div className="lp-distribution">
    <small>目标比例 / 实际比例 · 按当前 {total} 篇计算</small>
    {axes.map((a, i) => {
      const count = counts.get(a.id) ?? 0;
      const percent = total ? Math.round(count * 1000 / total) / 10 : 0;
      return <div className="lp-axis" key={a.id}><span>{a.name}</span>
        <div aria-hidden="true"><i style={{ width: percent + '%', background: colors[i % colors.length] }} /></div>
        <small>{a.percent}% / {percent}% · {count} 篇</small></div>;
    })}
    {missing > 0 && <small className="st-notice">包括 {missing} 篇未分配至启用主轴的文章。</small>}
  </div></Card>;
}

export function LaunchPlanPage() {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const profile = directory.accounts.find(a => a.account_id === directory.current && a.status === 'active');
  if (!profile) return <main className="cs-home st-page" aria-label="起号计划">
    <div className="cs-heading"><div><h1>账号策划</h1><p>把账号定位和栏目安排为可执行的文章计划。</p></div></div>
    <PlanningTabs current="launch" /><Card title="选择工作账号"><Empty icon="users">请先选择启用的工作账号。</Empty>
      <StudioButton onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton></Card>
  </main>;
  return <LaunchEditor key={profile.account_id} id={profile.account_id} name={profile.name} track={profile.track} rpc={strategyRpc} />;
}

function LaunchEditor({ id, name, track, rpc }: { id: string; name: string; track: string; rpc: WewriteRpc }) {
  const { navigate } = useStore();
  const [dialog, setDialog] = useState<'template' | 'ai' | 'history' | 'new' | LaunchArticle | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [pendingProposals, setPendingProposals] = useState(0);
  const [focusRequest, setFocusRequest] = useState<PlanningFocusTarget | null>(null);
  const { draft, strategy, book, dirty, notice, busy, loadFailed, change, reread, persist } = useLaunchEditor(rpc, id, dialog !== null);
  const plan = draft?.plan;
  const stored = book?.current;
  const active = stored && stored.status !== 'archived' ? stored : null;
  const stale = !!strategy && !!draft && draft.strategyRevision !== strategy.revision;
  const conflict = draft && draft.revision !== (stored?.revision ?? 0);
  const validSettings = !!plan && launchOptions.safeParse({
    cycleDays: plan.cycleDays, startDate: plan.startDate,
    weeklyFrequency: plan.weeklyFrequency, articleCount: plan.articleCount,
  }).success;
  const canGenerate = validSettings && !busy && !conflict && !stale && !loadFailed;
  const close = () => setDialog(null);
  function updateRow(row: LaunchArticle) {
    if (!plan) return;
    change({ ...plan, articles: plan.articles.some(a => a.id === row.id) ?
      plan.articles.map(a => a.id === row.id ? row : a) : [...plan.articles, row] });
    close();
  }
  return <main className="cs-home st-page lp-page" aria-label="起号计划">
    <div className="cs-heading"><div><h1>账号策划</h1><p>把账号定位和栏目安排为可执行的文章计划。</p></div>
      <div className="st-actions">
        {!assistantOpen && (
          <StudioButton onClick={() => setAssistantOpen(true)}>
            <Icon name="sparkles" size={12} />
            展开 AI 策划{pendingProposals > 0 ? `（待确认 ${pendingProposals}）` : ''}
          </StudioButton>
        )}
        <StudioButton disabled={!canGenerate} onClick={() => setDialog('template')}>使用模板</StudioButton>
        <StudioButton disabled={!canGenerate} onClick={() => setDialog('ai')}>AI 生成计划</StudioButton>
        <StudioButton disabled={!dirty || busy || !validSettings || stale || !!conflict || loadFailed} onClick={() => void persist('save')}>保存草案</StudioButton>
        <StudioButton primary disabled={!active || active.status !== 'draft' || busy || dirty || stale || loadFailed} onClick={() => void persist('confirm')}>确认计划</StudioButton>
      </div>
    </div>
    <PlanningTabs current="launch" />
    <StrategyAssistantPanel
      rpc={rpc}
      accountId={id}
      accountName={name}
      accountTrack={track}
      currentStrategy={strategy?.strategy ?? null}
      currentLaunchPlan={plan ?? null}
      stage="launch"
      open={assistantOpen}
      focusRequest={focusRequest}
      onClose={() => setAssistantOpen(false)}
      onPendingCountChange={setPendingProposals}
      onApplied={() => {
        reread();
      }}
    />
    {notice && <div role="status" className="st-notice">{notice} {loadFailed && <StudioButton onClick={reread}>重新读取</StudioButton>}</div>}
    {!book ? !loadFailed && <div className="st-strip">正在读取起号计划…</div> : !strategy || !draft || !plan ?
      <Card title="先保存账号策略"><Empty icon="list-checks">为「{name}」保存定位、主轴和栏目后即可开始。</Empty>
        <StudioButton onClick={() => navigate({ kind: 'strategy' })}>配置定位与栏目</StudioButton></Card> : <>
      <div className="st-strip lp-strip">
        <b>{plan.source.template === 'manual' ? '手动起号计划' : LAUNCH_TEMPLATES[plan.source.template].label}</b>
        <span>{name} · 策略 v{draft.strategyRevision}</span>
        <span>{dirty ? '草案 · 未保存修改' : active ? statusLabels[active.status] + ' · v' + active.revision : '新草案'}</span>
        <div className="lp-utilities">
          <button type="button" disabled={busy} onClick={reread}>重新读取</button>
          <button type="button" disabled={!stored || busy} onClick={() => setDialog('history')}>版本记录</button>
          {active && <button type="button" disabled={busy || dirty || loadFailed} onClick={() => void persist('archive')}>归档计划</button>}
        </div>
      </div>
      {stale && <div role="status" className="lp-warning">当前策略已更新至 v{strategy.revision}。请检查目标、栏目与主轴关联。
        <StudioButton disabled={busy} onClick={() => change(plan, strategy.revision)}>按最新策略校对</StudioButton></div>}
      <fieldset disabled={busy} className="st-fields"><div className="st-grid lp-grid">
        <PlanSettings plan={plan} change={change} /><Distribution plan={plan} strategy={strategy.strategy} /></div>
        {!validSettings && <p className="st-notice" role="status">请填写有效的开始日期、1–180 篇计划文章和每周 1–21 篇的频率。</p>}
        <Card title="文章计划" aside={<div className="lp-list-tools"><small>{plan.articles.length} / {plan.articleCount} 篇</small>
          <StudioButton disabled={plan.articles.length >= 180} onClick={() => setDialog('new')}>添加文章</StudioButton></div>}>
          {plan.articles.length ? <div className="st-scroll"><table><thead><tr>
            {['顺序', '暂定选题', '栏目', '起号阶段', '操作'].map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{plan.articles.map((row, i) => <tr key={row.id} data-article-id={row.id}>
              <td>{String(i + 1).padStart(2, '0')}</td><th scope="row">{row.title || '待填写选题'}</th>
              <td>{strategy.strategy.columns.find(c => c.id === row.columnId)?.name ?? '待选择'}</td>
              <td>{row.stage || '待选择'}</td><td><div className="st-row-actions">
                <button
                  type="button"
                  className="st-ai-mini-btn"
                  onClick={() => {
                    setAssistantOpen(true);
                    setFocusRequest({
                      kind: 'article',
                      id: row.id,
                      name: row.title || `第 ${i + 1} 篇`,
                      detail: row.stage ? `阶段：${row.stage}` : undefined,
                      stage: 'launch',
                      nonce: Date.now(),
                    });
                  }}
                >
                  AI 修改
                </button>
                <button type="button" onClick={() => setDialog(row)}>编辑</button>
                <Order index={i} length={plan.articles.length} name={row.title} onMove={by => change({ ...plan, articles: move(plan.articles, i, by) })} />
                <button type="button" onClick={() => {
                  if (window.confirm('从本草案移除「' + row.title + '」？')) change({ ...plan, articles: plan.articles.filter(a => a.id !== row.id) });
                }}>移除</button>
              </div></td></tr>)}</tbody></table></div> :
            <Empty icon="list-checks">添加第一篇文章，或从运营模板开始。</Empty>}
        </Card>
      </fieldset>
      {canGenerate && (dialog === 'template' || dialog === 'ai') && <PlanGenerator
        key={draft.revision + '/' + strategy.revision} mode={dialog} rpc={rpc} accountId={id} revision={draft.revision} strategy={strategy} plan={plan}
        close={close} apply={next => { change(next, strategy.revision); close(); }} />}
      {dialog === 'history' && <PlanHistory book={book} strategy={strategy.strategy} close={close} />}
      {(dialog === 'new' || (dialog && typeof dialog === 'object')) && <ArticleEditor
        original={typeof dialog === 'object' ? dialog : undefined} strategy={strategy.strategy} stages={plan.stages} close={close} commit={updateRow} />}
    </>}
  </main>;
}
