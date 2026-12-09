import { useId, useRef, useState } from 'react';
import type { CalendarBook, CalendarFields, CalendarItem } from '@/shared/editorial-calendar';
import type { Strategy } from '@/shared/strategy';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton, StudioModal } from './ui';
import { calendarLabels, fieldsOf, productionStates } from './calendar-display';
import { messageOf } from './useLaunchEditor';

export function CalendarEditDialog({ item, date, initialBook, strategy, rpc, close, saved }: {
  item?: CalendarItem; date: string; initialBook: CalendarBook; strategy?: Strategy; rpc: WewriteRpc;
  close(): void; saved(book: CalendarBook, date: string): void;
}) {
  const formId = useId();
  const [base, setBase] = useState(() => item ? fieldsOf(item) : {
    title: '', date, time: '09:00', notes: '', axisId: '', columnId: '', status: 'planning' as const,
    delayed: false, order: Math.min(999999, 1 + Math.max(0, ...initialBook.items.filter(i => i.date === date).map(i => i.order))),
  });
  const [form, setForm] = useState<CalendarFields>(base);
  const [revision, setRevision] = useState(initialBook.revision);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const scope = { account_id: initialBook.account_id };
  async function save() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    try {
      const next = await rpc.call<CalendarBook>('calendar/save', {
        ...scope, revision, ...(item ? { id: item.id } : {}), fields: form,
      });
      saved(next, form.date);
    } catch (error) {
      setNotice(messageOf(error));
      setFailed(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function reread() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const book = await rpc.call<CalendarBook>('calendar/read', scope);
      const newest = book.items.find(row => row.id === item?.id);
      if (item && !newest) throw Error('原排期已不存在。请复制需要的修改后关闭。');
      if (newest) {
        const remote = fieldsOf(newest);
        // Keep fields the editor changed, accept concurrent edits to untouched fields.
        const merged = Object.fromEntries((Object.keys(calendarLabels) as (keyof CalendarFields)[]).map(
          key => [key, form[key] === base[key] ? remote[key] : form[key]]
        )) as CalendarFields;
        if (form.axisId !== base.axisId || form.columnId !== base.columnId) {
          merged.axisId = form.axisId;
          merged.columnId = form.columnId;
        }
        setBase(remote);
        setForm(merged);
      }
      setRevision(book.revision);
      setNotice('已载入最新版本并保留你的修改，请逐项核对后保存。');
      setFailed(false);
    } catch (error) {
      setNotice(messageOf(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function dismiss() {
    if (lock.current) return;
    if (Object.keys(calendarLabels).some(key => form[key as keyof CalendarFields] !== base[key as keyof CalendarFields]) &&
        !window.confirm('放弃排期详情中尚未保存的修改？')) return;
    close();
  }
  const axes = strategy?.axes.filter(a => a.active || a.id === form.axisId) ?? [];
  const columns = strategy?.columns.filter(c => c.axisId === form.axisId && (c.active || c.id === form.columnId)) ?? [];
  return <StudioModal open title={item ? '排期详情' : '新建排期'} onClose={dismiss} closeLabel="关闭"
    footer={<>
      <StudioButton disabled={busy} onClick={dismiss}>取消</StudioButton>
      <StudioButton primary disabled={busy || !form.title.trim()} type="submit" form={formId}>保存排期</StudioButton>
    </>}
  >
    <form id={formId} className="st-dialog" onSubmit={e => { e.preventDefault(); void save(); }}>
      {item?.source && <small>起号计划 v{item.source.planRevision}{item.detached ? ' · 原计划已移除此篇' : ''}</small>}
      <fieldset disabled={busy} className="cal-form">
        <label>选题<input autoFocus required maxLength={3000} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
        <div className="lp-pair"><label>预计日期<input required type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></label>
          <label>预计时间<input required type="time" value={form.time} onChange={e => setForm({ ...form, time: e.target.value })} /></label></div>
        <small>北京时间 · Asia/Shanghai</small>
        <div className="lp-pair"><label>所属主轴<select value={form.axisId} onChange={e => setForm({ ...form, axisId: e.target.value, columnId: '' })}>
          <option value="">未分配</option>{form.axisId && !axes.some(a => a.id === form.axisId) && <option value={form.axisId}>{form.axisId}</option>}
          {axes.map(a => <option key={a.id} value={a.id}>{a.name}{!a.active && '（停用）'}</option>)}</select></label>
          <label>所属栏目<select value={form.columnId} onChange={e => setForm({ ...form, columnId: e.target.value })}>
            <option value="">未分配</option>{form.columnId && !columns.some(c => c.id === form.columnId) && <option value={form.columnId}>{form.columnId}</option>}
            {columns.map(c => <option key={c.id} value={c.id}>{c.name}{!c.active && '（停用）'}</option>)}</select></label></div>
        <div className="lp-pair"><label>生产状态<select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as CalendarFields['status'] })}>
          {Object.entries(productionStates).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label>排序<input type="number" min={1} max={999999} required value={form.order || ''} onChange={e => setForm({ ...form, order: Number(e.target.value) })} /></label></div>
        <label className="cal-check"><input type="checkbox" checked={form.delayed} onChange={e => setForm({ ...form, delayed: e.target.checked })} />标记延期</label>
        <label>备注<textarea rows={3} maxLength={3000} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></label>
      </fieldset>
      {notice && <p role="status" className="st-notice">{notice}</p>}
      {failed && <StudioButton disabled={busy} onClick={() => void reread()}>载入最新版本并保留修改</StudioButton>}
    </form>
  </StudioModal>;
}
