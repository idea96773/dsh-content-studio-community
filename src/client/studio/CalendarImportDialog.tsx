import { useEffect, useRef, useState } from 'react';
import type { CalendarBook, CalendarFields, CalendarPreview } from '@/shared/editorial-calendar';
import { calendarFrequencyNote } from '@/shared/calendar-suggestions';
import type { LaunchBook, StoredLaunchPlan } from '@/shared/launch-plan';
import type { Strategy } from '@/shared/strategy';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton, StudioModal } from './ui';
import { calendarLabels, displayField } from './calendar-display';
import { messageOf } from './useLaunchEditor';

const kindNames = { add: '新增', update: '同步更新', removed: '原计划已移除' };

export function CalendarImportDialog({ accountId, rpc, strategy, close, imported }: {
  accountId: string; rpc: WewriteRpc; strategy?: Strategy; close(): void;
  imported(book: CalendarBook, date?: string): void;
}) {
  const [preview, setPreview] = useState<CalendarPreview | null>(null);
  const [source, setSource] = useState<StoredLaunchPlan | null>(null);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState('');
  const [writing, setWriting] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    const scope = { account_id: accountId };
    async function load() {
      setPreview(null);
      setSource(null);
      setNotice('');
      try {
        const [book, plans] = await Promise.all([
          rpc.call<CalendarBook>('calendar/read', scope), rpc.call<LaunchBook>('launch/read', scope),
        ]);
        if (!active) return;
        const plan = plans.current;
        if (plan?.status !== 'confirmed') throw Error('当前起号计划尚未确认，请先在起号计划中确认版本。');
        const result = await rpc.call<CalendarPreview>('calendar/preview', {
          ...scope, revision: book.revision, planId: plan.id, planRevision: plan.revision,
        });
        if (active) { setSource(plan); setPreview(result); }
      } catch (error) {
        if (active) setNotice(messageOf(error));
      }
    }
    void load();
    return () => { active = false; };
  }, [accountId, rpc, reload]);
  async function apply() {
    if (!preview || lock.current) return;
    lock.current = true;
    setWriting(true);
    try {
      const result = await rpc.call<CalendarBook>('calendar/import', {
        account_id: accountId, revision: preview.revision, planId: preview.planId, planRevision: preview.planRevision,
      });
      imported(result, preview.changes.find(change => change.kind === 'add')?.after.date);
    } catch (error) {
      setPreview(null);
      setNotice(messageOf(error));
    } finally {
      lock.current = false;
      setWriting(false);
    }
  }
  const frequencyNote = source && calendarFrequencyNote(source.plan);
  const hasChanges = !!preview && (preview.changes.length > 0 || preview.versionOnly > 0);
  return <StudioModal open title="导入预览" onClose={() => { if (!lock.current) close(); }} closeLabel="关闭"
    footer={<>
      <StudioButton disabled={writing} onClick={close}>取消</StudioButton>
      <StudioButton primary disabled={writing || !hasChanges} onClick={() => void apply()}>确认导入</StudioButton>
    </>}
  >
    <div className="st-dialog">
      {notice && <div role="alert" className="st-notice">{notice} <StudioButton onClick={() => setReload(n => n + 1)}>重新预览</StudioButton></div>}
      {!preview && !notice && <p role="status">正在比对当前计划与账号日历…</p>}
      {preview && <><strong>已确认起号计划 · v{preview.planRevision}</strong>
        {frequencyNote && <small>{frequencyNote}</small>}
        {preview.versionOnly > 0 && <p>另有 {preview.versionOnly} 项仅更新来源版本，排期内容保持原值。</p>}
        {hasChanges ? <>
          <p>{Object.entries(kindNames).map(([key,name]) => name + ' ' + preview.changes.filter(c => c.kind === key).length + ' 项').join(' · ')}</p>
          <ol className="cal-changes">{preview.changes.map(change => {
            const fields = (Object.keys(calendarLabels) as (keyof CalendarFields)[]).filter(key =>
              change.before && change.before[key] !== change.after[key]);
            return <li key={change.articleId}><strong>{change.title}</strong>
              <small>{kindNames[change.kind]} · {change.after.date} {change.after.time}</small>
              {change.kind === 'add' && <small>{displayField(change.after, 'axisId', strategy)} / {displayField(change.after, 'columnId', strategy)} · {displayField(change.after, 'status')}</small>}
              {change.kind === 'removed' && <p>日历保留此项。需要归档时，可在排期详情中调整生产状态。</p>}
              {change.before && fields.map(key => <div className="cal-diff" key={key}>
                <b>{calendarLabels[key]}</b> {displayField(change.before!, key, strategy)} → {displayField(change.after, key, strategy)}</div>)}
              {change.preserved.map(key => <small key={key}>保留人工修改 · {calendarLabels[key]}：
                {displayField(change.after, key, strategy)}（计划建议：{displayField(change.suggested, key, strategy)}）</small>)}
            </li>;
          })}</ol></> : <p role="status">此版本已同步，现有排期无需更改。</p>}
      </>}
    </div>
  </StudioModal>;
}
