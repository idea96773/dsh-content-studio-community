import { useId, useEffect, useRef, useState } from 'react';
import { sameTopicRef, type TopicCard } from '@/shared/topic-center';
import { startDraft, topicDrafts, type TopicAction, type TopicBoard, type TopicDraft, type TopicScope } from './TopicDraft';
import { TopicFields } from './TopicFields';
import { StudioButton, StudioModal } from './ui';

const titles = { create: '新建选题', edit: '编辑选题', review: '核对并入队', withdraw: '撤回选题池' };
const actions = { create: '保存到选题池', edit: '保存到选题池', review: '确认加入待写队列', withdraw: '确认撤回' };
const methods = { create: 'topic/save', edit: 'topic/save', review: 'topic/enqueue', withdraw: 'topic/withdraw' };
export type TopicDialogState = { action: TopicAction; id: string };
export function dialogKey(dialog: TopicDialogState) { return dialog.action === 'create' ? 'new' : dialog.action + '/' + dialog.id; }

function useDialogFocus(form: React.RefObject<HTMLFormElement>) {
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = form.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const controls = () => [...dialog.querySelectorAll<HTMLElement>('button:enabled,input:enabled,select:enabled,textarea:enabled,summary')];
    (form.current?.querySelector<HTMLElement>('input:not([type=checkbox]),textarea,select') ?? controls()[0])?.focus();
    function trap(event: KeyboardEvent) {
      if (event.key !== 'Tab') return;
      const items = controls();
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
      if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
    }
    dialog.addEventListener('keydown', trap);
    return () => { dialog.removeEventListener('keydown', trap); if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, [form]);
}

export function TopicDialog({ rpc, accountId, action, id, board, card, close, saved, refresh }: TopicScope & TopicDialogState & {
  board: TopicBoard; card?: TopicCard; close(): void; saved(id: string, stage: TopicCard['stage'], message: string): void; refresh(): void;
}) {
  const formId = useId();
  const cache = topicDrafts({ rpc, accountId });
  const key = dialogKey({ action, id });
  const [restored] = useState(() => cache.has(key));
  const [, rerender] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const draft = cache.get(key) ?? startDraft(action, id, card, board);
  const editing = action === 'edit' || action === 'create';
  const conflict = !!card && draft.revision !== card.revision;
  const stageChanged = !!card && card.stage !== (action === 'withdraw' ? 'queue' : 'pool');
  const dirty = cache.has(key);
  useDialogFocus(form);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  function change(next: TopicDraft) { cache.set(key, next); rerender(n => n + 1); setError(''); }
  function cancel() { if (!pending.current) { cache.delete(key); close(); } }
  async function submit() {
    if (pending.current || conflict || stageChanged) return;
    const base = { account_id: accountId, id: draft.id, revision: draft.revision };
    let payload: object = base;
    if (editing) {
      if (!draft.fields.title.trim()) { setError('请填写选题名称。'); return; }
      if (draft.refs.some(ref => !board.catalog.items.some(option => sameTopicRef(ref, option.ref)))) {
        setError('请重新选择当前版本的资料，或移除原关联。'); return;
      }
      payload = { ...base, fields: draft.fields, refs: draft.refs, titleSourceId: draft.titleSourceId };
    } else if (action === 'review') {
      if (card?.problems.length) return;
      if (!draft.checked || !draft.evidence.trim() || !draft.difference.trim() || (card?.fields.medical && !draft.medicalReview)) {
        setError('请填写两项说明并完成核对。'); return;
      }
      payload = { ...base, evidence: draft.evidence, difference: draft.difference, checked: true, medicalReview: draft.medicalReview };
    }
    const request = new AbortController();
    pending.current = request; setBusy(true); setError('');
    try {
      const result = await rpc.call<TopicCard>(methods[action], payload, request.signal);
      if (request.signal.aborted) return;
      cache.delete(key);
      saved(result.id, result.stage, editing ? '已保存到本账号的选题池。' : action === 'review' ? '已确认入队。待写清单已更新。' : '已撤回选题池。');
    } catch (e) {
      if (!request.signal.aborted) { setError(e instanceof Error ? e.message : String(e)); refresh(); }
    } finally { pending.current = null; if (!request.signal.aborted) setBusy(false); }
  }
  const recoveredCreate = action === 'create' && !!card;
  return <StudioModal open title={recoveredCreate ? '核对已保存的选题' : titles[action]} closeLabel="关闭" onClose={cancel} className="tc-dialog"
    footer={<>
      <StudioButton disabled={busy} onClick={cancel}>取消</StudioButton>
      <StudioButton primary type="submit" form={formId} disabled={busy || conflict || stageChanged || (action === 'review' && !!card?.problems.length)}>
        {busy ? '正在保存…' : actions[action]}</StudioButton>
    </>}
  >
    <form id={formId} className="tc-form" ref={form} onSubmit={event => { event.preventDefault(); void submit(); }}>
      {restored && <p className="tc-notice">已恢复此账号尚未保存的输入。</p>}
      {recoveredCreate && <p className="tc-notice">上次新建的选题已保存。请核对当前版本后继续编辑。</p>}
      {draft.sourceChanged && <p className="tc-warning">关联来源已更新。已保留手填内容，请重新核对来源和说明。</p>}
      {stageChanged ? <p className="tc-warning" role="alert">选题所在清单已变化。请关闭窗口，查看最新选题。</p> :
        conflict && card && <div className="tc-warning" role="alert">另一位编辑已更新选题，请核对最新记录。
          <details><summary>查看最新选题</summary><p>{card.fields.title || '选题名称待重新核对'} · {card.fields.readers || '读者待定'}</p>
            <p>{card.fields.angle || '角度待定'} · {card.fields.format || '形式待定'}</p>
            <p>{board.catalog.columns.find(column => column.id === card.fields.columnId)?.name || '栏目待定'} · {card.fields.medical ? '涉及医学事实' : '常规选题'}</p>
            <p>{card.refs.map(source => source.status === 'current' ? source.title : '来源待重新核对').join('、') || '尚未关联资料'}</p></details>
          <StudioButton onClick={() => change({ ...draft, revision: card.revision, checked: false, medicalReview: false })}>已核对最新选题，保留我的输入</StudioButton>
        </div>}
      <fieldset disabled={busy || stageChanged} className="tc-form-fields">
        {editing ? <TopicFields {...{ draft, change }} catalog={board.catalog} create={action === 'create'}/> : <>
          <strong>{card?.fields.title || '选题名称待重新核对'}</strong>
          {action === 'review' ? <>
            {card?.review && <p className="tc-muted">已带入上次核对说明，请核对当前选题和来源后重新确认。</p>}
            {!!card?.problems.length && <div role="alert" className="tc-warning">{card.problems.map(problem => <p key={problem}>{problem}</p>)}</div>}
            <label>写作依据能支持哪些内容？（必填）<textarea maxLength={4000} value={draft.evidence} onChange={e => change({ ...draft, evidence: e.target.value })}/></label>
            <label>与相关内容的区别（必填）<textarea maxLength={4000} value={draft.difference} onChange={e => change({ ...draft, difference: e.target.value })}/></label>
            {card?.fields.medical && <label className="tc-check"><input type="checkbox" checked={draft.medicalReview} onChange={e => change({ ...draft, medicalReview: e.target.checked })}/>我已单独核对医学出处、内容边界和适用范围。</label>}
            <label className="tc-check"><input type="checkbox" checked={draft.checked} onChange={e => change({ ...draft, checked: e.target.checked })}/>我已核对资料和重复风险，确认进入本账号的待写清单。</label>
          </> : <p>将选题移回本账号的选题池。下次入队需要重新核对并确认。</p>}
        </>}
      </fieldset>
      {error && <p role="alert" className="tc-error">{error}</p>}
    </form>
  </StudioModal>;
}
