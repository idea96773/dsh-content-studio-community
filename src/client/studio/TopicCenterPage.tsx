import { useCallback, useEffect, useRef, useState } from 'react';
import { sameTopicRef, type TopicCard, type TopicList, type TopicOrigin, type TopicSources } from '@/shared/topic-center';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { TrackHotspots } from './TrackHotspots';
import { SectorDiscoveryPanel } from './SectorDiscoveryPanel';
import { Last30DaysPanel } from './Last30DaysPanel';
import { CustomSourcesPanel } from './CustomSourcesPanel';
import { TopicBadge, TopicCardDetail } from './TopicCardDetail';
import { dialogKey, TopicDialog, type TopicDialogState } from './TopicDialog';
import { origins, purgeSourceDrafts, topicDrafts, type TopicAction, type TopicBoard, type TopicScope } from './TopicDraft';
import { Card, Empty, StudioButton } from './ui';
import './topic-center.css';

type TopicStage = TopicCard['stage'] | 'track' | 'sector' | 'last30days' | 'custom-sources';

function Heading({ create, disabled }: { create?: () => void; disabled?: boolean }) {
  return <header className="cs-heading tc-heading"><div><h1>选题中心</h1><p>聚合知乎 API、last30days-cn 近 30 天中文全网研判与自定义数据源，将热点线索一键沉淀为待写选题或直接起稿。</p></div>
    <div className="tc-actions"><span className="tc-zhihu-pill"><span className="tc-zhihu-dot" aria-hidden="true"/>多源发现</span>
      {create && <StudioButton primary onClick={create} disabled={disabled}><Icon name="plus" size={16}/>新建选题</StudioButton>}</div></header>;
}

export function TopicCenterPage({ initialTab }: { initialTab?: TopicStage } = {}) {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const active = directory.accounts.find(account => account.account_id === directory.current && account.status === 'active');
  if (!active) return <main className="cs-home tc-page" aria-label="选题中心"><Heading/><Card title="选择工作账号">
    <Empty icon="users">请先选择工作账号，再查看该账号的选题池。</Empty><StudioButton onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton>
  </Card></main>;
  return <TopicWorkspace key={active.account_id} accountId={active.account_id} track={active.track} rpc={strategyRpc} initialTab={initialTab}/>;
}

function TopicWorkspace({ rpc, accountId, track, initialTab }: TopicScope & { track: string; initialTab?: TopicStage }) {
  const {navigate}=useStore();
  const [board, setBoard] = useState<TopicBoard>();
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [stage, setStage] = useState<TopicStage>(initialTab ?? 'track');
  const [query, setQuery] = useState(''), [origin, setOrigin] = useState<TopicOrigin | ''>('');
  const [selectedId, setSelectedId] = useState('');
  const [dialog, setDialog] = useState<TopicDialogState>();
  const [detail, setDetail] = useState<{ board: TopicBoard; card: TopicCard }>();
  const reading = useRef<HTMLElement>(null);
  const pending = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const scope = { account_id: accountId };
    const drafts = topicDrafts({ rpc, accountId });
    function closeRevoked(keys: Set<string>) {
      if (!keys.size) return;
      setDialog(old => old && keys.has(dialogKey(old)) ? undefined : old);
      setNotice('关联资料的使用权限已变化，已清除涉及该来源的草稿。');
    }
    try {
      // Hide withdrawn data as soon as either response sees it, even if the other RPC stalls.
      const read = async () => {
        const [list, catalog] = await Promise.all([
          rpc.call<TopicList>('topic/list', scope, request.signal).then(list => {
            if (request.signal.aborted) return list;
            const invalid = list.items.flatMap(card => card.refs.filter(source => source.status !== 'current'));
            const revoked = new Set(invalid.filter(source => source.status === 'restricted').map(source => source.ref.id));
            const removed = new Set<string>();
            for (const [key, draft] of drafts) {
              if (draft.dependencies.some(ref => revoked.has(ref.id)) || draft.staleIds?.some(id => revoked.has(id))) {
                drafts.delete(key); removed.add(key);
              }
            }
            closeRevoked(removed);
            if (invalid.length) setBoard(old => old?.catalog.items.some(option => revoked.has(option.ref.id)
              || invalid.some(source => sameTopicRef(option.ref, source.ref))) ? undefined : old);
            return list;
          }),
          rpc.call<TopicSources>('topic/sources', scope, request.signal).then(catalog => {
            if (request.signal.aborted) return catalog;
            const before = [...drafts.keys()];
            purgeSourceDrafts({ rpc, accountId }, catalog);
            closeRevoked(new Set(before.filter(key => !drafts.has(key))));
            const options = new Map(catalog.items.map(source => [source.ref.id, source.ref]));
            setBoard(old => old?.catalog.items.some(source => {
              const latest = options.get(source.ref.id);
              return !latest || !sameTopicRef(source.ref, latest);
            }) ? undefined : old);
            return catalog;
          }),
        ]);
        return { cards: list.items, catalog };
      };
      const consistent = (next: TopicBoard) => {
        const options = new Map(next.catalog.items.map(option => [option.ref.id, option.ref]));
        return next.cards.every(card => card.account_id === accountId && card.refs.every(source => {
          const option = options.get(source.ref.id);
          if (source.status === 'restricted') return !option;
          const matches = !!option && sameTopicRef(source.ref, option);
          return source.status === 'current' ? matches : !matches;
        }));
      };
      let next = await read();
      if (request.signal.aborted) return;
      if (!consistent(next)) {
        setBoard(undefined);
        next = await read();
        if (request.signal.aborted) return;
        if (!consistent(next)) throw Error('资料正在更新，请重新读取选题。');
      }
      setBoard(next); setError('');
      return next;
    } catch (e) {
      if (!request.signal.aborted) { setBoard(undefined); setError(e instanceof Error ? e.message : String(e)); }
    }
  }, [rpc, accountId]);
  useEffect(() => {
    void refresh();
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const timer = window.setInterval(visible, 15000);
    window.addEventListener('focus', visible); document.addEventListener('visibilitychange', visible);
    return () => { pending.current?.abort(); window.clearInterval(timer); window.removeEventListener('focus', visible); document.removeEventListener('visibilitychange', visible); };
  }, [refresh]);

  const term = query.trim().toLocaleLowerCase();
  const activeStage: TopicCard['stage'] = stage === 'queue' ? 'queue' : 'pool';
  const candidates = board?.cards.filter(card => card.stage === activeStage) ?? [];
  const shown = candidates.filter(card => (!origin || origin === card.fields.origin) &&
    [card.fields.title, card.fields.readers, card.fields.angle].some(value => value.toLocaleLowerCase().includes(term)));
  const selected = shown.find(card => card.id === selectedId) ?? shown[0];
  useEffect(() => {
    if (!board || !selected) return;
    const request = new AbortController();
    void rpc.call<TopicCard>('topic/read', { account_id: accountId, id: selected.id }, request.signal).then(card => {
      if (request.signal.aborted) return;
      if (card.account_id !== accountId || card.id !== selected.id) throw Error('选题账号或标识已变化，请重新读取。');
      if (card.revision !== selected.revision || card.usable !== selected.usable || card.fields.title !== selected.fields.title ||
        !card.refs.every(source => selected.refs.some(previous => sameTopicRef(source.ref, previous.ref) && source.status === previous.status))) {
        setBoard(undefined); void refresh(); return;
      }
      setDetail({ board, card });
    }).catch(e => {
      if (!request.signal.aborted) { setBoard(undefined); setError(e instanceof Error ? e.message : String(e)); }
    });
    return () => request.abort();
  }, [rpc, accountId, board, selected, refresh]);
  useEffect(() => {
    if (initialTab) setStage(initialTab);
  }, [initialTab]);
  function switchStage(next: TopicStage, id = '') {
    setStage(next); setSelectedId(id); setQuery(''); setOrigin(''); setNotice('');
  }
  function sendToCompose(title: string, fresh = false) {
    try {
      if (title.trim()) {
        window.sessionStorage.setItem(fresh ? 'dsh-studio.v3-prefill-topic.' + accountId : 'dsh-studio.v3-prefill-topic', title.trim());
      }
    } catch { /* optional */ }
    navigate({ kind: 'compose', entry: 'materials', ...(fresh ? {fresh:true} : {}) });
  }
  async function open(action: TopicAction) {
    const id = action === 'create' ? topicDrafts({ rpc, accountId }).get('new')?.id ?? crypto.randomUUID() : selected?.id;
    if (!id) return;
    const current = await refresh();
    if (current && (action === 'create' || current.cards.some(card => card.id === id))) setDialog({ id, action });
  }
  const column = (card: TopicCard) => board?.catalog.columns.find(item => item.id === card.fields.columnId)?.name || (card.fields.columnId ? '原栏目已停用' : '栏目待定');
  const dialogCard = board?.cards.find(card => card.id === dialog?.id);
  const visibleCard = detail?.board === board && detail?.card.id === selected?.id ? detail?.card : selected;
  return <main className="cs-home tc-page" aria-label="选题中心">
    <Heading create={() => void open('create')} disabled={!board}/>
    <nav className="tc-tabs" aria-label="选题视图">
      <button type="button" aria-pressed={stage === 'track'} onClick={() => switchStage('track')}>赛道热点</button>
      <button type="button" data-testid="tc-tab-sector" aria-pressed={stage === 'sector'} onClick={() => switchStage('sector')}>知乎 API 发现</button>
      <button type="button" data-testid="tc-tab-last30days" aria-pressed={stage === 'last30days'} onClick={() => switchStage('last30days')}>last30days-cn</button>
      <button type="button" data-testid="tc-tab-custom-sources" aria-pressed={stage === 'custom-sources'} onClick={() => switchStage('custom-sources')}>自定义数据源</button>
      {(['pool', 'queue'] as const).map(tab => <button type="button" key={tab}
        aria-pressed={tab === stage} onClick={() => switchStage(tab)}>{tab === 'pool' ? '选题池' : '已确认队列'}<span>{board?.cards.filter(card => card.stage === tab).length}</span></button>)}
    </nav>
    {notice && <p className="tc-notice" role="status">{notice}</p>}
    {stage === 'track' ? (
      <TrackHotspots rpc={rpc} accountId={accountId} track={track} compose={title=>sendToCompose(title,true)} added={() => { setNotice('已加入当前账号选题池。'); void refresh(); }}/>
    ) : stage === 'sector' ? (
      <SectorDiscoveryPanel
        key={accountId}
        rpc={rpc}
        accountId={accountId}
        onOpenSettings={() => navigate({ kind: 'settings', section: 'hotspots' })}
        onTopicCreated={(id, title) => {
          setNotice(`已将「${title.slice(0, 36)}」加入选题池草案。`);
          setSelectedId(id);
          void refresh();
        }}
      />
    ) : stage === 'last30days' ? (
      <Last30DaysPanel
        key={accountId}
        rpc={rpc}
        accountId={accountId}
        onTopicCreated={(id, title) => {
          setNotice(`已将「${title.slice(0, 36)}」加入选题池草案。`);
          setSelectedId(id);
          void refresh();
        }}
        onSendToCompose={sendToCompose}
      />
    ) : stage === 'custom-sources' ? (
      <CustomSourcesPanel
        key={accountId}
        rpc={rpc}
        accountId={accountId}
        onTopicCreated={(id, title) => {
          setNotice(`已将「${title.slice(0, 36)}」加入选题池草案。`);
          setSelectedId(id);
          void refresh();
        }}
        onSendToCompose={sendToCompose}
      />
    ) : (<>
    {error && <div className="tc-error" role="alert">{error} <StudioButton onClick={() => void refresh()}>重新读取选题</StudioButton></div>}
    <div className="tc-board"><section className="tc-paper tc-list" aria-label="选题清单">
      <header className="tc-meta"><h2>{activeStage === 'pool' ? '候选选题' : '待写选题'}</h2><small>{board ? shown.length + ' 项' : '…'}</small></header>
      <div className="tc-filters"><input type="search" aria-label="搜索选题" placeholder="搜索选题、读者或角度" value={query} onChange={event => setQuery(event.target.value)}/>
        <select aria-label="筛选选题来源" value={origin} onChange={event => setOrigin(event.target.value as TopicOrigin | '')}>
          <option value="">全部来源</option>{Object.entries(origins).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></div>
      {shown.map(card => <button type="button" className="tc-entry" key={card.id} aria-pressed={selected?.id === card.id} onClick={() => {
        setSelectedId(card.id); setNotice('');
        const pane = reading.current;
        if (pane && getComputedStyle(pane.parentElement!).gridTemplateColumns.split(' ').length === 1) pane.scrollIntoView?.({ block: 'start' });
      }}><span className="tc-meta"><small>{origins[card.fields.origin]}</small><TopicBadge card={card}/></span>
        <strong>{card.fields.title || '选题名称待重新核对'}</strong><small>{column(card)} · {card.fields.format || '形式待定'}</small></button>)}
      {!board && !error && <p role="status" className="tc-empty">正在读取选题…</p>}
      {board && !shown.length && <p className="tc-empty">{candidates.length ? '没有符合筛选条件的选题。' : activeStage === 'pool' ?
        '这个账号还没有候选选题。点击「新建选题」开始。' : '确认选题后，可在这里查看待写清单。'}</p>}
    </section><section ref={reading} className="tc-paper tc-detail" aria-label="选题卡">
      {visibleCard ? (
        <TopicCardDetail
          write={() => navigate({ kind: 'writing-brief', topicId: visibleCard.id })}
          compose={() => {
            try {
              if (visibleCard.fields.title.trim()) {
                window.sessionStorage.setItem('dsh-studio.v3-prefill-topic', visibleCard.fields.title.trim());
              }
            } catch { /* optional */ }
            navigate({ kind: 'compose', entry: 'materials' });
          }}
          key={visibleCard.id}
          card={visibleCard}
          column={column(visibleCard)}
          open={action => void open(action)}
        />
      ) : (
        <p className="tc-empty">选择一张选题卡查看详情。</p>
      )}
    </section></div>
    </>)}
    <footer className="tc-source-foot">
      <span>已接入知乎 API、last30days-cn 近 30 天跨平台研判与自定义 RSS / Atom / JSON 数据源。Reddit、X、YouTube 等上游原版来源未接入本页。</span>
    </footer>
    {dialog && board && (dialog.action === 'create' || dialogCard) && <TopicDialog key={dialogKey(dialog)} {...{ rpc, accountId, board, ...dialog }}
      card={dialogCard} close={() => setDialog(undefined)} refresh={() => void refresh()}
      saved={(id, stage, message) => { setDialog(undefined); switchStage(stage, id); setNotice(message); void refresh(); }}/>}
  </main>;
}
