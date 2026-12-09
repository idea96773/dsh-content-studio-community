import { useCallback, useEffect, useRef, useState } from 'react';
import type { PeerDetail, PeerList, PeerRow, PeerStatus } from '@/shared/peer-research';
import { useStore } from '../store';
import { Icon } from '../components/Icon';
import { useAccountContext } from './account-context';
import { PeerArticle, PeerBadge } from './PeerArticle';
import { forgetDrafts, statusLabels, type EditKind, type PeerScope } from './PeerDraft';
import { PeerEditor } from './PeerEditor';
import { usePeerRead } from './PeerRead';
import { Card, Empty, StudioButton } from './ui';
import './peer-research.css';

function Heading({ onOpenLibrary }: { onOpenLibrary?(): void }) {
  return <header className="cs-heading pr-heading"><div><h1>同行研究</h1>
    <p>对照同行文章的表达方式，记录值得独立回答的问题。</p></div>
    {onOpenLibrary && <StudioButton onClick={onOpenLibrary}>返回素材库</StudioButton>}
  </header>;
}

export function PeerResearchPage() {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const profile = directory.accounts.find(a => a.account_id === directory.current && a.status === 'active');
  if (!profile) return <main className="cs-home pr-page" aria-label="同行研究"><Heading onOpenLibrary={() => navigate({ kind: 'library' })}/>
    <Card title="选择工作账号"><Empty icon="users">请先选择工作账号，再查看该账号的同行文章。</Empty>
      <div className="pr-empty-action"><StudioButton onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton></div></Card></main>;
  return <PeerResearchWorkspace key={profile.account_id} accountId={profile.account_id} rpc={strategyRpc}/>;
}

function ResearchRecord({ rpc, accountId, row, epoch, refresh, saved }: PeerScope & {
  row: PeerRow; epoch: number; refresh(): void; saved(message: string): void;
}) {
  const result = usePeerRead<PeerDetail>(rpc, 'peer/read', { account_id: accountId, id: row.id }, epoch);
  const [edit, setEdit] = useState<EditKind | null>(null);
  const detail = result?.value;
  useEffect(() => {
    if (detail?.status === 'restricted') {
      forgetDrafts({ rpc, accountId }, row.id);
      setEdit(null);
    }
  }, [rpc, accountId, row.id, detail?.status]);
  if (result?.error) return <div className="pr-error" role="alert">{result.error} <StudioButton onClick={refresh}>重新读取详情</StudioButton></div>;
  if (!detail) return <p role="status" className="pr-empty">正在读取研究笔记…</p>;
  return <>
    <PeerArticle key={[detail.version, detail.anchor?.version, detail.anchor?.paragraph].join('/')} detail={detail} edit={kind => { setEdit(kind); refresh(); }}/>
    {edit && detail.status !== 'restricted' && <PeerEditor {...{ rpc, accountId, detail, refresh }} kind={edit}
      close={() => setEdit(null)} saved={message => { setEdit(null); saved(message); }}/>}
  </>;
}

function TopicComparison({ list, compare }: { list: PeerList; compare(topic: string): void }) {
  return <section className="pr-panel pr-compare" aria-label="话题对照">
    <div className="pr-split"><h2>话题在样本中的分布</h2><small>已复核 {list.reviewed} / {list.total} 篇</small></div>
    <p>按当前账号已复核的文章计数。同一篇文章可归入多个话题。</p>
    {list.topics.map(group => {
      const percent = list.reviewed ? Math.round(100 * group.articleCount / list.reviewed) : 0;
      return <div className="pr-group" key={group.topic}>
        <div><b>{group.topic}</b><small>{group.articleCount} 篇 · {group.publisherCount} 个已知来源账号</small>
          <div className="pr-bar" role="meter" aria-label={group.topic + '覆盖比例'} aria-valuemin={0}
            aria-valuemax={100} aria-valuenow={percent}><span style={{ width: percent + '%' }}/></div></div>
        <div className="pr-examples">{group.articles.map(a => <div key={a.id}><small>{a.publisher || '来源待补'} · {a.title}</small>{a.question}</div>)}</div>
        <StudioButton onClick={() => compare(group.topic)}>对照来源</StudioButton></div>;
    })}
    {!list.topics.length && <p className="pr-empty">暂无可对照的话题。为已核对的文章记录读者问题和话题后，可在这里比较来源。</p>}
  </section>;
}

export function PeerResearchWorkspace({ rpc, accountId, embedded = false, initialId = '', onRequestImport }: PeerScope & {
  embedded?: boolean;
  initialId?: string;
  onRequestImport?(): void;
}) {
  const { navigate } = useStore();
  const [view, setView] = useState<'articles' | 'topics'>('articles');
  const [query, setQuery] = useState(''), [publisher, setPublisher] = useState('all');
  const [status, setStatus] = useState<PeerStatus | ''>(''), [topic, setTopic] = useState('');
  const [choice, setChoice] = useState(initialId), [epoch, setEpoch] = useState(0), [notice, setNotice] = useState('');
  useEffect(() => {
    if (initialId) {
      setChoice(initialId);
      setView('articles');
    }
  }, [initialId]);
  const detailPane = useRef<HTMLElement>(null);
  const refresh = useCallback(() => setEpoch(prev => prev + 1), []);
  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(visible, 15000);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);
  const result = usePeerRead<PeerList>(rpc, 'peer/list', { account_id: accountId,
    ...(view === 'articles' && {
      ...(query.trim() && { query: query.trim() }), ...(status && { status }),
      ...(publisher !== 'all' && { publisher: publisher === 'unknown' ? '' : publisher.slice(5) }), ...(topic && { topic }),
    }),
  }, epoch);
  const list = result?.value;
  const selected = list?.items.find(row => row.id === choice) ?? list?.items[0];
  useEffect(() => {
    if (!list) return;
    // Revoked articles may have disappeared from the active search or topic filter.
    const restricted = list.restrictedIds ?? list.items.filter(row => row.status === 'restricted').map(row => row.id);
    for (const id of restricted) forgetDrafts({ rpc, accountId }, id);
    if (publisher.startsWith('name:') && !list.publishers.includes(publisher.slice(5))) setPublisher('all');
    if (topic && !list.topics.some(group => group.topic === topic)) setTopic('');
  }, [rpc, accountId, list, publisher, topic]);
  function select(id: string) {
    setChoice(id); setNotice('');
    const pane = detailPane.current;
    if (pane && getComputedStyle(pane.parentElement!).gridTemplateColumns.split(' ').length === 1)
      pane.scrollIntoView?.({ block: 'start' });
  }
  function compare(value: string) {
    setQuery(''); setPublisher('all'); setStatus(''); setTopic(value); setChoice(''); setNotice(''); setView('articles');
  }
  const content = (
    <>
      {!embedded && <Heading onOpenLibrary={() => navigate({ kind: 'library' })} />}
      <nav className="pr-tabs" aria-label="研究视图">
        <button type="button" aria-pressed={view === 'articles'} onClick={() => { setView('articles'); setNotice(''); }}><Icon name="file-text"/>文章研究</button>
        <button type="button" aria-pressed={view === 'topics'} onClick={() => { setView('topics'); setNotice(''); }}><Icon name="columns-2"/>话题对照</button></nav>
      {notice && <p role="status" className="pr-notice">{notice}</p>}
      {result?.error && <div role="alert" className="pr-error">{result.error} <StudioButton onClick={refresh}>重新读取</StudioButton></div>}
      {view === 'articles' ? <div className="pr-spread"><section className="pr-panel pr-catalog" aria-label="同行文章">
        <div className="pr-split"><h2>同行文章</h2><small>{list ? list.items.length + ' 篇' : '…'}</small></div>
        <div className="pr-controls"><input type="search" value={query} maxLength={4000} aria-label="搜索文章" placeholder="搜索标题或读者问题"
          onChange={e => setQuery(e.target.value)}/><div>
          <select value={publisher} aria-label="筛选来源账号" onChange={e => setPublisher(e.target.value)}>
            <option value="all">全部来源账号</option><option value="unknown">待补来源</option>
            {list?.publishers.filter(Boolean).map(name => <option key={name} value={'name:' + name}>{name}</option>)}</select>
          <select value={status} aria-label="筛选研究状态" onChange={e => setStatus(e.target.value as PeerStatus | '')}>
            <option value="">全部状态</option>{Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></div>
          {topic && <button type="button" className="pr-clear" onClick={() => setTopic('')}>{topic}　× 清除话题</button>}</div>
        {!result && <p role="status" className="pr-empty">正在读取同行文章…</p>}
        {list?.items.map(row => <button type="button" key={row.id} className="pr-row" aria-pressed={selected?.id === row.id} onClick={() => select(row.id)}>
          <span className="pr-row-meta"><span>{row.publisher || '来源待补'}</span><span>{row.date.slice(5) || '日期待补'}</span></span>
          <strong>{row.title}</strong><PeerBadge status={row.status}/></button>)}
        {list && !list.items.length && <p className="pr-empty">{list.total ? '没有匹配的文章。可清除筛选或修改关键词。' : '当前账号还没有本地同行文章。'}</p>}
        {list?.total === 0 && <div className="pr-empty-action"><StudioButton onClick={() => onRequestImport ? onRequestImport() : navigate({ kind: 'library' })}>前往资料库导入同行文章</StudioButton></div>}
      </section><section ref={detailPane} className="pr-panel pr-reading" aria-label="研究笔记">
        {selected?.status === 'restricted' ? <>
          <div className="pr-split"><small>文章研究笔记</small><PeerBadge status="restricted"/></div><h2>{selected.title}</h2>
          <p className="pr-warning">本机使用未授权。恢复授权后可查看片段、研究笔记和话题归类。</p>
        </> : selected ? <ResearchRecord key={selected.id} row={selected} {...{ rpc, accountId, epoch, refresh }}
          saved={message => { setNotice(message); refresh(); }}/> : <p className="pr-empty">选择同行文章后可查看研究笔记。</p>}
      </section></div> : list ? <>
        <TopicComparison list={list} compare={compare}/><p className="pr-foot">统计限于当前账号的资料样本。</p>
        {list.total === 0 && <StudioButton onClick={() => onRequestImport ? onRequestImport() : navigate({ kind: 'library' })}>前往资料库导入同行文章</StudioButton>}
      </> : !result && <p role="status" className="pr-empty">正在读取话题对照…</p>}
    </>
  );
  if (embedded) return <div className="pr-page pr-embedded">{content}</div>;
  return <main className="cs-home pr-page" aria-label="同行研究">{content}</main>;
}
