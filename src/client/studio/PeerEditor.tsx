import { useId, useEffect, useRef, useState } from 'react';
import type { PeerDetail } from '@/shared/peer-research';
import { peerNote, peerSource } from '@/shared/peer-research';
import { PeerPassage } from './PeerArticle';
import { draftKey, draftsFor, guardOf, newDraft, noteLabels, requiresReview, type EditKind, type PeerDraft, type PeerScope } from './PeerDraft';
import { StudioButton, StudioModal } from './ui';

function useModalFocus(form: React.RefObject<HTMLFormElement>) {
  useEffect(() => {
    const opener = document.activeElement;
    const modal = form.current?.closest<HTMLElement>('[role="dialog"]');
    if (!modal) return;
    form.current?.querySelector<HTMLElement>('input,select,textarea')?.focus();
    function trap(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !modal) return;
      const elements = Array.from(modal.querySelectorAll<HTMLElement>('button:enabled, input:enabled, textarea:enabled, select:enabled, summary'))
        .filter(element => !element.closest('details:not([open])') || element.tagName === 'SUMMARY');
      const first = elements[0], last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    modal.addEventListener('keydown', trap);
    return () => { modal.removeEventListener('keydown', trap); if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, [form]);
}

export function PeerEditor({ rpc, accountId, kind, detail, close, saved, refresh }: PeerScope & {
  kind: EditKind; detail: PeerDetail; close(): void; saved(message: string): void; refresh(): void;
}) {
  const formId = useId();
  const cache = draftsFor(rpc);
  const key = draftKey(accountId, detail.id, kind);
  const [restored] = useState(() => cache.has(key));
  const [draft, setDraft] = useState(() => cache.get(key) ?? newDraft(kind, detail));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const dirty = cache.has(key);
  const conflict = requiresReview(draft.guard, detail);
  const para = detail.current?.paragraphs.find(p => p.number === draft.paragraph);
  useModalFocus(form);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  function change(next: PeerDraft) {
    cache.set(key, next); setDraft(next); setError('');
  }
  function cancel() {
    if (pending.current) return;
    cache.delete(key); close();
  }
  async function save() {
    if (pending.current || conflict || detail.status === 'restricted') return;
    const base = { account_id: accountId, id: detail.id, ...draft.guard };
    let payload;
    if (kind === 'source') {
      const result = peerSource.safeParse(draft.source);
      if (!result.success) { setError(result.error.issues[0].message); return; }
      payload = { ...base, source: result.data };
    } else {
      if (!draft.note.question.trim()) { setError('请先填写一个具体的读者问题。'); return; }
      if (!para) { setError('请核对并选择当前版本的来源段落。'); return; }
      const tags = [...new Set(draft.tagInput.split(/[、,，]/).map(t => t.trim()).filter(Boolean))];
      const result = peerNote.safeParse({ ...draft.note, tags });
      if (!result.success) { setError('请检查字段长度。每个话题最多 100 字，可登记 40 个话题。'); return; }
      payload = { ...base, note: result.data, paragraph: para.number };
    }
    const request = new AbortController();
    pending.current = request; setBusy(true); setError('');
    try {
      await rpc.call(kind === 'note' ? 'peer/saveNote' : 'peer/saveSource', payload, request.signal);
      if (request.signal.aborted) return;
      cache.delete(key); saved(kind === 'source' ? '已保存来源记录。' : '已保存研究笔记。');
    } catch (e) {
      if (!request.signal.aborted) { setError(e instanceof Error ? e.message : String(e)); refresh(); }
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return <StudioModal open title={kind === 'source' ? '核对文章来源' : '编辑研究笔记'} closeLabel="关闭" className="pr-dialog" onClose={cancel}
    footer={<>
      <StudioButton disabled={busy} onClick={cancel}>取消</StudioButton>
      <StudioButton type="submit" form={formId} primary disabled={busy || conflict}>{busy ? '正在保存…' : kind === 'source' ? '保存来源记录' : '保存研究笔记'}</StudioButton>
    </>}
  >
    <form id={formId} ref={form} className="pr-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      <p>{detail.title} · 资料 v{detail.version}</p>
      {restored && <p className="pr-notice">已恢复此账号下尚未保存的输入。</p>}
      {conflict && <div className="pr-warning" role="alert">资料、授权或笔记已更新。请核对当前记录，你的输入已保留。
        <details><summary>查看最新保存的{kind === 'note' ? '研究笔记' : '来源'}</summary>
          {kind === 'source' ? <p>{[detail.source?.publisher || '来源待补', detail.source?.date || '发布日期待补', detail.source?.url || '链接待补'].join(' · ')}</p> :
            detail.note ? <dl className="pr-facts">{(Object.keys(noteLabels) as (keyof typeof noteLabels)[]).map(field =>
              <div className="pr-pair" key={field}><dt>{noteLabels[field]}</dt><dd>{detail.note?.[field] || '待记录'}</dd></div>)}
              <dt>话题归类</dt><dd>{detail.note.tags.join('、') || '待归类'}</dd></dl> : <p>尚未记录研究笔记。</p>}
        </details>
        <StudioButton onClick={() => change({ ...draft, guard: guardOf(detail) })}>已核对当前记录，保留我的输入</StudioButton>
      </div>}
      <fieldset disabled={busy}>{kind === 'source' ? <>
          {detail.sourceChecked && <small>上次核对来源依据　{detail.sourceChecked.sourceName} · {detail.sourceChecked.relativePath} · v{detail.sourceChecked.version}</small>}
        <label>来源公众号<input maxLength={160} value={draft.source.publisher} onChange={e => change({ ...draft, source: { ...draft.source, publisher: e.target.value } })}/></label>
        <label>原文发布日期<input type="date" value={draft.source.date} onChange={e => change({ ...draft, source: { ...draft.source, date: e.target.value } })}/></label>
        <label>公众号原文链接（可留空）<input maxLength={2048} value={draft.source.url} onChange={e => change({ ...draft, source: { ...draft.source, url: e.target.value } })}/></label>
        <small>请按原文填写，待核对的字段可留空。</small>
      </> : <>
        {detail.current && <PeerPassage snapshot={detail.current} paragraph={draft.paragraph} select={paragraph => change({ ...draft, paragraph })}/>}
        {(Object.keys(noteLabels) as (keyof typeof noteLabels)[]).map(field => <label key={field}>
          {noteLabels[field]}{field === 'question' && '（必填）'}
          {field === 'verify' ? <textarea maxLength={4000} value={draft.note[field]} onChange={e => change({ ...draft, note: { ...draft.note, [field]: e.target.value } })}/> :
            <input maxLength={4000} aria-required={field === 'question' || undefined} value={draft.note[field]}
              onChange={e => change({ ...draft, note: { ...draft.note, [field]: e.target.value } })}/>}</label>)}
        <label>话题归类（多个话题用顿号分隔）<input value={draft.tagInput} onChange={e => change({ ...draft, tagInput: e.target.value })}/></label>
        <small>医疗或数值结论请另找权威来源核验。</small>
      </>}</fieldset>
      {error && <div className="pr-error" role="alert">{error}</div>}
    </form>
  </StudioModal>;
}
