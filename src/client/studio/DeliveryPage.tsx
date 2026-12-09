import { useEffect, useRef, useState } from 'react';
import { type DeliveryFile, type DeliveryList, type DeliveryMethod, type DeliveryView, type ReviewState } from '@/shared/delivery';
import { useAccountContext } from './account-context';
import { useStore } from '../store';
import type { WewriteRpc } from '../lib/rpc';
import { Card, Empty, StudioButton } from './ui';
import { DeliveryReview, type ReviewWork } from './DeliveryReview';
import { DeliveryStatusBar } from './DeliveryStatusBar';
import type { EvidenceWork } from './MedicalEvidence';
import { DeliveryDrafts } from './DeliveryDrafts';
import { DeliveryFeedback } from './DeliveryFeedback';
import { DeliveryPerformance } from './DeliveryPerformance';
import './Delivery.css';

export type DeliveryTab = 'review' | 'drafts' | 'feedback';
const tabs = { review: '质量审核', drafts: '平台改稿', feedback: '运营回填' };
export const stateText: Record<ReviewState, string> = {
  pending: '待审核', approved: '母稿已签核', changes: '需修改', judgment: '待人工判断', stale: '需重新签核', blocked: '来源需复核',
};
export interface DeliveryPanelProps {
  view: DeliveryView;
  busy: boolean;
  run(method: DeliveryMethod, fields: object, message: string, receive?: (file: DeliveryFile) => Promise<void>): Promise<boolean>;
}
export function DeliveryPage({ articleId, initialTab = 'review' }: { articleId?: string; initialTab?: DeliveryTab }) {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const account = directory.accounts.find(a => a.account_id === directory.current && a.status === 'active');
  if (!account) return <main className="cs-home dl-page"><header className="cs-heading"><h1>稿件交付</h1></header>
    <Card title="选择工作账号"><Empty icon="users">选择具名账号后，可审核母稿、导出平台稿及登记运营数据。</Empty>
      <StudioButton onClick={() => navigate({kind: 'accounts'})}>进入账号管理</StudioButton></Card></main>;
  return <DeliveryWorkspace key={[account.account_id, articleId, initialTab].join('/')} accountId={account.account_id}
    accountName={account.name} rpc={strategyRpc} articleId={articleId} initialTab={initialTab}
    openOriginal={id=>navigate({kind:'article',id})}
    openLayout={id=>navigate({kind:'layout',articleId:id})}/>;
}
export function DeliveryWorkspace({ accountId, accountName, articleId, initialTab, rpc, openOriginal, openLayout }: {
  accountId: string; accountName: string; articleId?: string; initialTab: DeliveryTab; rpc: WewriteRpc;
  openOriginal?:(id:string)=>void; openLayout?:(id:string)=>void;
}) {
  const [list, setList] = useState<DeliveryList>();
  const [selected, select] = useState(articleId ?? '');
  const [tab, setTab] = useState(initialTab);
  const [view, setView] = useState<DeliveryView>();
  const [evidenceWork, setEvidenceWork] = useState<EvidenceWork>();
  const [reviewWork, setReviewWork] = useState<ReviewWork>();
  const [writeError, setWriteError] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const active = useRef(true), locked = useRef(false), request = useRef(0);
  const currentId = selected || list?.items[0]?.id || '';
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    const update = () => { if (!locked.current) setRefresh(n => n + 1); };
    window.addEventListener('focus', update);
    const timer = window.setInterval(update, 20000);
    return () => { window.removeEventListener('focus', update); window.clearInterval(timer); };
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    rpc.call<DeliveryList>('delivery/list', { account_id: accountId }, abort.signal).then(rows => {
      if (!abort.signal.aborted) setList(rows);
    }).catch(e => { if (!abort.signal.aborted) { setList(undefined); setView(undefined); setError(String(e.message ?? e)); } });
    return () => abort.abort();
  }, [accountId, rpc, refresh]);
  const row = list?.items.find(a => a.id === currentId);
  useEffect(() => {
    if (!row || row.reviewState === 'blocked') { setView(undefined); return; }
    const abort = new AbortController();
    const seq = ++request.current;
    rpc.call<DeliveryView>('delivery/read', { account_id: accountId, articleId: row.id }, abort.signal).then(next => {
      if (!abort.signal.aborted && seq === request.current) {
        if (next.account_id !== accountId || next.article.id !== row.id || next.articleId !== row.id) throw Error('当前账号无法读取这篇母稿');
        setView(next); setError('');
      }
    }).catch(e => {
      if (!abort.signal.aborted && seq === request.current) { setView(undefined); setError(String(e.message ?? e)); }
    });
    return () => abort.abort();
  }, [accountId, currentId, row?.reviewState, row?.sourceVersion, refresh, rpc, !!row]);
  const run: DeliveryPanelProps['run'] = async (method, fields, message, receive) => {
    if (!view || locked.current || view.article.id !== currentId) return false;
    locked.current = true; setBusy(true); setError(''); setWriteError(''); setNotice(''); request.current++;
    try {
      const payload = { account_id: accountId, articleId: view.article.id, revision: view.revision, sourceVersion: view.sourceVersion, ...fields };
      const result = await rpc.call<DeliveryView | DeliveryFile>(method, payload);
      if (!active.current) return false;
      const next = 'view' in result ? result.view : result;
      if (next.account_id !== accountId || next.articleId !== currentId || next.article.id !== currentId) throw Error('当前账号无法读取这篇母稿');
      setView(next);
      setList(prev => prev && { items: prev.items.map(item => item.id === next.article.id
        ? { id: item.id, title: next.article.title, sourceVersion: next.sourceVersion, approved: next.approved, reviewState: next.reviewState } : item) });
      if (receive && 'view' in result) await receive(result);
      setNotice(message);
      return true;
    } catch (e) {
      if (active.current) {
        const message = e instanceof Error ? e.message : String(e);
        setWriteError(message);
        if (method === 'delivery/saveEvidence' || method === 'delivery/review' || /更新|冲突|许可|来源.*变化|账号已|归档/.test(message)) {
          if (/许可|账号已|归档/.test(message)) setView(undefined);
          setRefresh(n => n+1);
        }
      }
      return false;
    } finally { locked.current = false; if (active.current) setBusy(false); }
  };
  const shown = row && row.reviewState !== 'blocked' && view?.article.id === currentId ? view : undefined;
  const title = initialTab === 'feedback' ? '运营复盘' : '稿件交付';
  return <main className="cs-home dl-page" aria-label={title}>
    <header className="cs-heading dl-heading"><div><h1>{title}</h1><p>{accountName} · 母稿审核、平台版本与实测数据</p></div>
      <StudioButton disabled={busy} onClick={() => { setError(''); setWriteError(''); setRefresh(n => n+1); }}>刷新记录</StudioButton></header>
    {error && <div role="alert" className="dl-alert">{error}</div>}
    {writeError && <div role="alert" className="dl-alert">{writeError}</div>}
    {notice && <div role="status" className="dl-notice">{notice}</div>}
    {tab === 'feedback' && <DeliveryPerformance accountId={accountId} rpc={rpc} refresh={JSON.stringify([refresh,view?.article.id,view?.revision])}
      open={openOriginal || (id=>{select(id);setTab('review');})}/>}
    {!list ? <Card title="母稿目录"><p>{error ? '暂时无法读取稿件。' : '正在读取账号稿件…'}</p></Card>
      : !list.items.length ? <Card title="当前账号暂无母稿"><Empty icon="file-pen">在文章生产中保存第一篇母稿后，即可在这里审核。</Empty></Card>
      : <><section className="dl-selector"><label>工作母稿<select value={currentId} disabled={busy}
        onChange={e => { if(e.target.value === currentId)return; select(e.target.value); setView(undefined); setEvidenceWork(undefined); setReviewWork(undefined); setNotice(''); setError(''); setWriteError(''); }}>
        {!row && <option value={currentId}>当前稿件不可用</option>}
        {list.items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        {row && (
          <div className="dl-selector-meta">
            <span className="dl-version-chip" data-testid="dl-version-chip">
              v{row.versionNumber ?? shown?.statusSummary?.versionNumber ?? 1} · r{row.layoutRevision ?? shown?.layout?.revision ?? 0}
            </span>
            <span className="dl-state" data-approved={row.approved}>{stateText[row.reviewState]}</span>
            {row.approved && openLayout && (
              <StudioButton primary onClick={() => openLayout(row.id)}>进入公众号排版</StudioButton>
            )}
          </div>
        )}</section>
        {shown && <DeliveryStatusBar view={shown} />}
        <nav className="dl-tabs" aria-label="交付环节">{(Object.keys(tabs) as DeliveryTab[]).map(t =>
          <button type="button" disabled={busy} key={t} aria-current={t === tab ? 'page' : undefined}
            onClick={() => { setTab(t); setNotice(''); }}>{tabs[t]}</button>)}</nav>
        {!shown ? <Card title={row?.reviewState === 'blocked' ? '来源需复核' : '母稿详情'}>
          <p>{row?.reviewState === 'blocked' ? '请到选题及任务书核对来源版本和使用授权。' : !row ? '请选择本账号的其他母稿。' : error || '正在读取…'}</p></Card>
          : <div key={shown.articleId + shown.sourceVersion}>
              {tab === 'review' && <DeliveryReview view={shown} busy={busy} run={run} rpc={rpc} refresh={refresh}
                work={evidenceWork?.articleId === currentId ? evidenceWork : undefined} changeWork={setEvidenceWork}
                reviewWork={reviewWork?.articleId === currentId ? reviewWork : undefined} changeReview={setReviewWork}
                openLayout={openLayout} openOriginal={openOriginal}/>}
              {tab === 'drafts' && <DeliveryDrafts view={shown} busy={busy} run={run}/>}
              {tab === 'feedback' && <DeliveryFeedback view={shown} busy={busy} run={run}/>}
            </div>}</>}
  </main>;
}
