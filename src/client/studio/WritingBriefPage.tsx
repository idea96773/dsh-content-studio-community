import { DailyProductionPanel } from './DailyProductionPanel';
import { redactLogText } from '@/shared/redaction';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WritingDetail, WritingStartItem, WritingStartResult, WritingSummary } from '@/shared/writing-brief';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { StudioButton } from './ui';
import { fieldsFrom, inputFrom, validateBrief, WritingBriefEditor, type BriefInput } from './WritingBriefEditor';
import './writing-brief.css';

const labels = {new:'待整理',draft:'草稿',confirmed:'已确认',stale:'需复核'};
const runs = {queued:'已排队',running:'写作中',succeeded:'成稿完成',failed:'写作失败',interrupted:'已中断',cancelled:'已取消'};
type Draft = {revision: number; topicRevision: number; input: BriefInput};
const sessions = new WeakMap<WewriteRpc, Map<string, Map<string, Draft>>>();
function draftsFor(rpc: WewriteRpc, account: string) {
  const accounts = sessions.get(rpc) ?? new Map<string, Map<string,Draft>>();
  sessions.set(rpc,accounts);
  const drafts = accounts.get(account) ?? new Map<string,Draft>();
  accounts.set(account,drafts);
  return drafts;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const failed = (row: WritingSummary) => row.attempt && ['failed','cancelled','interrupted'].includes(row.attempt.status);

export function WritingBriefPage({ initialTopicId }: {initialTopicId?: string}) {
  const {directory,strategyRpc} = useAccountContext()!;
  const {navigate} = useStore();
  const account = directory.accounts.find(a => a.account_id === directory.current && a.status === 'active');
  if (!account) return <main className="cs-home wb-page"><h1>写作任务书</h1><section className="wb-paper">
    <p>选择工作账号后，可整理已入队选题的写作任务书。</p>
    <StudioButton onClick={() => navigate({kind:'accounts'})}>选择工作账号</StudioButton>
    <StudioButton onClick={() => navigate({kind:'compose'})}>打开原工作区新建任务</StudioButton>
  </section></main>;
  return <WritingBriefWorkspace key={[account.account_id,initialTopicId].join('/')} rpc={strategyRpc} account={account.account_id} initialTopicId={initialTopicId}/>;
}
export function WritingBriefWorkspace({rpc,account,initialTopicId}: {rpc:WewriteRpc; account:string; initialTopicId?:string}) {
  const {navigate} = useStore();
  const drafts = draftsFor(rpc,account);
  const [items,setItems] = useState<WritingSummary[]>(), [selected,select] = useState(initialTopicId ?? '');
  const [detail,setDetail] = useState<WritingDetail>(), [preview,setPreview] = useState(false);
  const [editKey,edit] = useState(0), [selectedIds,check] = useState<string[]>([]);
  const [error,setError] = useState(''), [notice,setNotice] = useState(''), [busy,setBusy] = useState(false);
  const [errors,setErrors] = useState<Record<string,string>>({});
  const lock = useRef(false), request = useRef<AbortController>(), alive = useRef(true);
  const current = useRef(selected);
  current.current = selected;
  const refresh = useCallback(async () => {
    request.current?.abort();
    const op = new AbortController();
    request.current = op;
    try {
      const list = await rpc.call<{items:WritingSummary[]}>('brief/list',{account_id:account},op.signal);
      if (op.signal.aborted) return;
      for (const [id,draft] of drafts) {
        const row = list.items.find(r => r.id === id);
        if (!row || row.status === 'stale' || row.topicRevision !== draft.topicRevision) drafts.delete(id);
      }
      setItems(list.items);
      const row = list.items.find(r => r.id === current.current) ?? list.items[0];
      if (!row) { setDetail(undefined); setPreview(false); return; }
      if (row.status === 'stale') { setDetail(undefined); setPreview(false); }
      const next = await rpc.call<WritingDetail>('brief/read',{account_id:account,id:row.id},op.signal);
      if (op.signal.aborted) return;
      if (next.status === 'stale' || (drafts.get(next.id) && drafts.get(next.id)!.topicRevision !== next.topicRevision)) {
        drafts.delete(next.id); setPreview(false);
      }
      if (drafts.get(next.id) && drafts.get(next.id)!.revision !== next.revision) setPreview(false);
      setDetail(next); select(next.id); current.current = next.id;
      return next;
    } catch (e) {
      if (!op.signal.aborted) { setDetail(undefined); setItems(undefined); setPreview(false); setError(errorText(e)); }
    }
  },[account,drafts,rpc]);
  useEffect(() => {
    alive.current = true;
    const update = () => { if (!lock.current) void refresh(); };
    update(); window.addEventListener('focus',update);
    const timer = window.setInterval(update,5000);
    return () => { alive.current = false; request.current?.abort(); window.removeEventListener('focus',update); window.clearInterval(timer); };
  },[refresh]);
  function pick(id: string) {
    current.current = id; select(id); setDetail(undefined); setPreview(false); setError(''); setNotice('');
    void refresh();
  }
  async function act(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice(''); request.current?.abort();
    try { await fn(); }
    catch (e) { if (alive.current) { setError(errorText(e)); setPreview(false); await refresh(); } }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  const draft = drafts.get(selected);
  const input = draft?.input ?? (detail && inputFrom(detail.fields));
  const conflict = !!detail && !!draft && draft.revision !== detail.revision;
  function change(value: BriefInput) {
    if (!detail) return;
    drafts.set(selected,{revision:draft?.revision ?? detail.revision,topicRevision:detail.topicRevision,input:value});
    setNotice(''); edit(editKey+1);
  }
  async function mutate(action:'save'|'preview'|'confirm'|'adopt') {
    if (!input || !detail || conflict) return;
    const invalid = action === 'adopt' ? undefined : validateBrief(input,action !== 'save');
    if (invalid) { setError(invalid.message); document.getElementById('wb-' + invalid.field)?.focus(); return; }
    await act(async () => {
      if (action === 'preview') {
        const next = await refresh();
        if (next && next.status !== 'stale' && next.id === detail.id && next.revision === detail.revision && next.topicRevision === detail.topicRevision) setPreview(true);
        else if (alive.current) setError('任务书或来源已变化，请重新核对');
        return;
      }
      const result = await rpc.call<WritingDetail>('brief/' + action,{
        account_id:account,id:detail.id,revision:detail.revision,topicRevision:detail.topicRevision,
        ...(action === 'adopt' ? {} : {fields:fieldsFrom(input)}),
      });
      drafts.delete(detail.id);
      if (!alive.current) return;
      setDetail(result); setPreview(false);
      setNotice(action === 'confirm' ? '任务书已确认，可发起写作。' : action === 'save' ? '草稿已保存。' : '已采用新修订，请重新核对任务书。');
      await refresh();
    });
  }
  function canStart(row: WritingSummary) {
    return row.status === 'confirmed' && !drafts.has(row.id) && (!row.attempt || failed(row));
  }
  async function start(rows: WritingSummary[]) {
    await act(async () => {
      const selection: WritingStartItem[] = rows.filter(canStart).map(r => ({id:r.id,revision:r.revision,
        ...(r.attempt ? {retryRunId:r.attempt.runId} : {})}));
      if (!selection.length) return;
      const result = await rpc.call<{items:WritingStartResult[]}>('brief/start',{account_id:account,items:selection});
      if (!alive.current) return;
      setErrors(previous => {
        const next = {...previous};
        for (const item of result.items) { if (item.error) next[item.id] = item.error; else delete next[item.id]; }
        return next;
      });
      const rejected = result.items.filter(r => r.error).length;
      check([]); setNotice(`已处理 ${result.items.length} 项，${rejected} 项未能启动。`);
      await refresh();
    });
  }
  const chosen = (items ?? []).filter(row => selectedIds.includes(row.id) && canStart(row));
  return <main className="cs-home wb-page" aria-label="写作任务书">
    <header className="cs-heading"><div><h1>写作任务书</h1><p>从待写选题确定问题、内容边界和作者可用的资料。</p></div>
      <StudioButton onClick={() => navigate({kind:'topic-center'})}>返回选题中心</StudioButton></header>
    {error && <p role="alert" className="wb-error">{error} <StudioButton onClick={() => void refresh()}>重新读取</StudioButton></p>}
    {notice && <p role="status">{notice}</p>}
    <DailyProductionPanel rpc={rpc} account={account} items={items}/>
    <section className="wb-paper wb-queue"><header><h2>待写选题</h2>
      <StudioButton disabled={busy || !chosen.length} onClick={() => void start(chosen)}>批量开始写作{chosen.length ? '（' + chosen.length + '）' : ''}</StudioButton></header>
      {items === undefined && !error && <p role="status">正在读取待写清单…</p>}
      {items?.length === 0 && <p>当前账号还没有待写选题。请到选题中心核对一张选题卡并加入队列。</p>}
      {items?.map(row => <div className="wb-row" key={row.id}>
        <input type="checkbox" aria-label={'批量选择 ' + row.title} disabled={busy || !canStart(row) || (chosen.length >= 30 && !selectedIds.includes(row.id))}
          checked={selectedIds.includes(row.id) && !!canStart(row)} onChange={e => check(e.target.checked ? [...selectedIds,row.id] : selectedIds.filter(id => id !== row.id))}/>
        <button type="button" disabled={busy} aria-pressed={selected === row.id} onClick={() => pick(row.id)}>{row.title || '选题待重新核对'}<small>{labels[row.status]}</small></button>
        {row.attempt && <span>{runs[row.attempt.status]}</span>}
        {row.attempt?.articleId && <StudioButton onClick={() => navigate({kind:'article',id:row.attempt!.articleId!})}>打开成稿</StudioButton>}
        {canStart(row) && <StudioButton disabled={busy} onClick={() => void start([row])}>{failed(row) || errors[row.id] ? '重试此项' : '开始写作'}</StudioButton>}
        {(errors[row.id] || row.attempt?.message) && row.status !== 'stale' && <p role="alert">{redactLogText(errors[row.id] || row.attempt?.message || '')}</p>}
      </div>)}
    </section>
    {conflict && <div className="wb-note">另一位编辑已更新任务书。当前输入保留在此页面。
      <StudioButton onClick={() => { drafts.delete(selected); edit(editKey+1); }}>读取已保存版本</StudioButton>
      <StudioButton onClick={() => { drafts.set(selected,{...draft!,revision:detail!.revision}); edit(editKey+1); }}>在新版本上继续当前输入</StudioButton></div>}
    {detail?.status === 'stale' ? <section className="wb-paper"><h2>任务书需复核</h2>
      <p>{detail.usable ? '选题已重新入队，采用当前修订后可重新整理任务书。' : '选题已撤回或来源已变化，请返回选题中心核对并重新入队。'}</p>
      {detail.usable && <StudioButton disabled={busy} onClick={() => void mutate('adopt')}>采用当前选题修订</StudioButton>}
    </section> : detail?.card && input && <WritingBriefEditor detail={detail} input={input} busy={busy || conflict} dirty={!!draft}
      preview={preview} onEdit={change} save={() => void mutate('save')} showPreview={() => void mutate('preview')}
      closePreview={() => setPreview(false)} confirm={() => void mutate('confirm')}/>}
  </main>;
}
