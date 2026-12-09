import { useEffect, useRef, useState } from 'react';
import type { CalendarBook, CalendarItem } from '@/shared/editorial-calendar';
import type { LaunchBook, StoredLaunchPlan } from '@/shared/launch-plan';
import type { StoredStrategy, Strategy } from '@/shared/strategy';
import type { WewriteRpc } from '../lib/rpc';
import { useAccountContext } from './account-context';
import { PlanningTabs } from './PlanningTabs';
import { StrategyAssistantPanel } from './StrategyAssistantPanel';
import type { PlanningFocusTarget } from './planning-prompts';
import { Empty, StudioButton } from './ui';
import { CalendarEditDialog } from './CalendarEditDialog';
import { CalendarImportDialog } from './CalendarImportDialog';
import { chinaToday, displayField, inMonth, moveMonth, productionStates } from './calendar-display';
import { messageOf } from './useLaunchEditor';
import './strategy.css';
import './launch.css';
import './calendar.css';

function MonthGrid({ month, rows, edit }: { month: string; rows: CalendarItem[]; edit(i: CalendarItem): void }) {
  const first = new Date(month + '-01T00:00:00Z');
  const offset = (first.getUTCDay() + 6) % 7;
  const last = new Date(first);
  last.setUTCMonth(first.getUTCMonth() + 1, 0);
  const count = last.getUTCDate();
  const byDay = new Map<string, CalendarItem[]>();
  for (const row of rows) {
    const entries = byDay.get(row.date) ?? [];
    entries.push(row);
    byDay.set(row.date, entries);
  }
  const today = chinaToday();
  return <div className="cal-month" aria-label="月历视图">
    <div className="cal-week">{Array.from('一二三四五六日', weekday => <span key={weekday}>周{weekday}</span>)}</div>
    <div className="cal-grid">{Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
      const day = i - offset + 1;
      if (day < 1 || day > count) return <div key={i} className="cal-blank" aria-hidden="true" />;
      const date = month + '-' + String(day).padStart(2, '0');
      return <div className="cal-day" key={i} data-date={date}><time dateTime={date} aria-current={date === today ? 'date' : undefined}>{day}</time>
        {byDay.get(date)?.map(item => <button type="button" key={item.id} className="cal-event" data-status={item.status} data-delayed={item.delayed}
          title={item.time + ' ' + item.title + ' · ' + productionStates[item.status]} onClick={() => edit(item)}>
          <span>{item.time}</span> {item.title}</button>)}</div>;
    })}</div>
  </div>;
}

function CalendarList({ rows, strategy, edit }: { rows: CalendarItem[]; strategy?: Strategy; edit(i: CalendarItem): void }) {
  if (!rows.length) return <Empty icon="calendar-clock">当前月份和筛选条件下暂无排期。</Empty>;
  return <div className="st-scroll cal-list"><table><thead><tr>
    {['预计发布时间','文章','栏目','生产状态','排序'].map(t => <th key={t}>{t}</th>)}</tr></thead><tbody>
    {rows.map(row => <tr key={row.id}><td><time dateTime={row.date + 'T' + row.time + ':00+08:00'}>{row.date} {row.time}</time></td>
      <th scope="row"><button type="button" className="st-detail-link" onClick={() => edit(row)}>{row.title}</button></th>
      <td>{displayField(row, 'columnId', strategy)}</td><td>{productionStates[row.status]}{row.delayed && ' · 延期'}</td><td>{row.order}</td></tr>)}
  </tbody></table></div>;
}

export function EditorialCalendar() {
  const { directory, strategyRpc } = useAccountContext()!;
  const profile = directory.accounts.find(a => a.account_id === directory.current && a.status === 'active');
  if (!profile) return null;
  return <CalendarWorkspace key={profile.account_id} accountId={profile.account_id} name={profile.name} track={profile.track} rpc={strategyRpc} />;
}

function CalendarWorkspace({ accountId, name, track, rpc }: { accountId: string; name: string; track: string; rpc: WewriteRpc }) {
  const [book, setBook] = useState<CalendarBook | null>(null);
  const [strategy, setStrategy] = useState<StoredStrategy | null>(null);
  const [source, setSource] = useState<StoredLaunchPlan | null>(null);
  const [month, setMonth] = useState(() => chinaToday().slice(0, 7));
  const [view, setView] = useState<'month' | 'list'>('month');
  const [column, setColumn] = useState('');
  const [status, setStatus] = useState('');
  const [dialog, setDialog] = useState<'import' | 'new' | CalendarItem | null>(null);
  const [notice, setNotice] = useState('');
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [pendingProposals, setPendingProposals] = useState(0);
  const [focusRequest, setFocusRequest] = useState<PlanningFocusTarget | null>(null);
  const reads = useRef(0);
  const editing = useRef(false);
  useEffect(() => { editing.current = dialog !== null; }, [dialog]);
  useEffect(() => {
    let live = true;
    const scope = { account_id: accountId };
    async function read() {
      if (editing.current) return;
      const sequence = ++reads.current;
      try {
        const [latest, plan, saved] = await Promise.all([
          rpc.call<CalendarBook>('calendar/read', scope), rpc.call<LaunchBook>('launch/read', scope),
          rpc.call<StoredStrategy | null>('strategy/read', scope),
        ]);
        if (live && sequence === reads.current && !editing.current) {
          setBook(latest); setSource(plan.current); setStrategy(saved); setReadError('');
        }
      } catch (error) {
        if (live && sequence === reads.current) setReadError(messageOf(error));
      }
    }
    void read();
    window.addEventListener('focus', read);
    return () => { live = false; window.removeEventListener('focus', read); };
  }, [accountId, rpc, refresh]);
  const close = () => { setDialog(null); };
  function saved(next: CalendarBook, newDate?: string) {
    reads.current++;
    setBook(next);
    setReadError('');
    if (newDate) setMonth(newDate.slice(0, 7));
    setNotice(dialog === 'import' ? '已同步到当前账号日历' : '排期已保存');
    setDialog(null);
    setRefresh(n => n + 1);
  }
  const rows = inMonth(month, book?.items ?? [], column, status);
  const columns = new Map(strategy?.strategy.columns.map(c => [c.id, c.name]));
  for (const row of book?.items ?? []) if (row.columnId && !columns.has(row.columnId)) columns.set(row.columnId, row.columnId);
  const stale = source && book?.items.some(i => i.source?.planId === source.id && i.source.planRevision !== source.revision);
  const today = chinaToday();
  const initialDate = month === today.slice(0, 7) ? today : month + '-01';
  const yearMonth = month.split('-').map(Number);
  return <main aria-label="账号内容排期" className="cs-home st-page cal-page">
    <div className="cs-heading"><div><h1>内容排期</h1><p>安排当前账号的文章，跟进预计发布时间和生产状态。</p></div>
      <div className="st-actions">
        <StudioButton
          onClick={() => {
            setAssistantOpen(true);
            setFocusRequest({
              kind: 'schedule',
              name: `${name} 内容排期`,
              stage: 'schedule',
              nonce: Date.now(),
            });
          }}
        >
          AI 调整排期{pendingProposals > 0 ? `（待确认 ${pendingProposals}）` : ''}
        </StudioButton>
        <StudioButton disabled={!book || source?.status !== 'confirmed' || !!readError} onClick={() => setDialog('import')}>导入起号计划</StudioButton>
        <StudioButton primary disabled={!book || !!readError} onClick={() => setDialog('new')}>新建排期</StudioButton></div></div>
    <PlanningTabs current="schedule" />
    <StrategyAssistantPanel
      rpc={rpc}
      accountId={accountId}
      accountName={name}
      accountTrack={track}
      currentStrategy={strategy?.strategy ?? null}
      currentLaunchPlan={source?.status !== 'archived' ? source?.plan ?? null : null}
      stage="schedule"
      open={assistantOpen}
      focusRequest={focusRequest}
      onClose={() => setAssistantOpen(false)}
      onPendingCountChange={setPendingProposals}
      onApplied={() => {
        setRefresh((n) => n + 1);
        setNotice('已同步 AI 策划排期更新');
      }}
    />
    <div className="st-strip lp-strip"><b>{name}</b><span>{book ? '共 ' + book.items.length + ' 项排期' : '正在读取…'}</span>
      <span>{source?.status === 'confirmed' ? '已确认起号计划 v' + source.revision :
        source?.status === 'archived' ? '起号计划已归档' : source ? '起号计划草案 v' + source.revision : '暂无已确认计划'}</span>
      <button type="button" onClick={() => setRefresh(n => n + 1)}>重新读取</button></div>
    {stale && <div className="lp-warning" role="status">起号计划已更新至 v{source.revision}。
      {source.status === 'confirmed' ? <StudioButton onClick={() => setDialog('import')}>预览同步差异</StudioButton> : '现有排期保留，确认新版本后可比对。'}</div>}
    {readError && <div className="st-notice" role="alert">{readError}</div>}
    {notice && <div className="st-notice" role="status">{notice}</div>}
    {book && <><div className="cal-toolbar"><div className="cs-filter" aria-label="排期视图">
      <button type="button" aria-pressed={view === 'month'} onClick={() => setView('month')}>月历</button>
      <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>列表</button></div>
      <label>栏目<select aria-label="栏目筛选" value={column} onChange={e => setColumn(e.target.value)}>
        <option value="">全部栏目</option>{Array.from(columns, ([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>状态<select aria-label="状态筛选" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">全部状态</option>{Object.entries(productionStates).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    </div><section className="cs-card cal-card" aria-label="日历">
      <header className="cal-pager"><button aria-label="上个月" type="button" disabled={month === '0001-01'} onClick={() => setMonth(moveMonth(month, -1))}>‹</button>
        <h2>{yearMonth[0]} 年 {yearMonth[1]} 月</h2>
        <button aria-label="下个月" type="button" disabled={month === '9999-12'} onClick={() => setMonth(moveMonth(month, 1))}>›</button>
        <input type="month" aria-label="查看月份" min="0001-01" max="9999-12" value={month} onChange={e => {
          if (/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value) && e.target.value.slice(0,4) !== '0000') setMonth(e.target.value);
        }} /><small>北京时间 · Asia/Shanghai</small></header>
      {view === 'month' ? <MonthGrid month={month} rows={rows} edit={setDialog} /> : <CalendarList rows={rows} strategy={strategy?.strategy} edit={setDialog} />}
    </section></>}
    {book && dialog && dialog !== 'import' && <CalendarEditDialog item={dialog === 'new' ? undefined : dialog} date={initialDate} initialBook={book}
      strategy={strategy?.strategy} rpc={rpc} close={close} saved={saved} />}
    {dialog === 'import' && <CalendarImportDialog accountId={accountId} rpc={rpc} strategy={strategy?.strategy} close={close} imported={saved} />}
  </main>;
}
