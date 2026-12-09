import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { LibraryCategory, LibraryDetail, LibraryItem, LibraryList } from '@/shared/library';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { LibraryRecord } from './LibraryRecord';
import { ImportDirectory, RegisterFeishu } from './LibraryDialogs';
import { PeerResearchWorkspace } from './PeerResearchPage';
import { categories, categoryOptions, dateText, errorText, formatOf, type LibraryScope } from './library-display';
import { writePrefillMaterials } from './p08-storage';
import { Card, Empty, StudioButton } from './ui';
import './library.css';

type LibraryTab = 'all' | 'recent' | 'peer';

function Heading({ children }: { children?: ReactNode }) {
  return (
    <header className="cs-heading lb-heading">
      <div>
        <h1>素材库与同行研究</h1>
        <p>直接浏览采集目录文章、勾选多篇参考素材，一步带入创作工作台。</p>
      </div>
      {children}
    </header>
  );
}

export function LibraryPage() {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const account = directory.accounts.find(a => a.account_id === directory.current && a.status === 'active');
  if (!account) {
    return (
      <main className="cs-home lb-page" aria-label="资料库">
        <Heading />
        <Card title="选择工作账号">
          <Empty icon="users">请先选择工作账号，再查看或导入该账号的资料。</Empty>
          <div className="lb-empty-action">
            <StudioButton onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton>
          </div>
        </Card>
      </main>
    );
  }
  return <AccountLibrary key={account.account_id} accountId={account.account_id} rpc={strategyRpc} />;
}

function AccountLibrary({ rpc, accountId }: LibraryScope) {
  const { navigate } = useStore();
  const [watchItemIds, setWatchItemIds] = useState<Set<string>>();
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [tab, setTab] = useState<LibraryTab>('all');
  const [peerFocusId, setPeerFocusId] = useState('');
  const [filter, setFilter] = useState<LibraryCategory | 'all'>('all');
  const [onlyWithImages, setOnlyWithImages] = useState(false);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState('');
  const [picks, setPicks] = useState<{ id: string; version: number }[]>([]);
  const pickedIds = picks.map(pick => pick.id);
  const [watchDir, setWatchDir] = useState('');
  const [dialog, setDialog] = useState<'import' | 'watch' | 'scan' | 'link' | null>(null);
  const [load, setLoad] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const detailPane = useRef<HTMLElement>(null);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError('');
    void rpc.call<LibraryList>('library/list', { account_id: accountId }, request.signal).then(list => {
      if (!request.signal.aborted) {
        setItems(list.items);
        setWatchItemIds(list.watchItemIds && new Set(list.watchItemIds));
      }
    }).catch(e => {
      if (!request.signal.aborted) setError(errorText(e));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [rpc, accountId, load]);

  useEffect(() => {
    const request = new AbortController();
    void rpc.call<{ directory: string }>('library/watchDir/get', { account_id: accountId }, request.signal)
      .then(saved => { if (!request.signal.aborted) setWatchDir(saved.directory); })
      .catch(e => { if (!request.signal.aborted) setNotice(errorText(e)); });
    return () => request.abort();
  }, [accountId, rpc]);

  const term = query.trim().toLowerCase();
  const [matches, setMatches] = useState<{ term: string; ids: Set<string> }>();
  useEffect(() => {
    if (!term || term.length > 200) { setMatches(undefined); return; }
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      void rpc.call<{ ids: string[] }>('library/search', { account_id: accountId, query: term }, request.signal)
        .then(result => { if (!request.signal.aborted) setMatches({ term, ids: new Set(result.ids) }); })
        .catch(() => { if (!request.signal.aborted) setMatches(undefined); });
    }, 180);
    return () => { request.abort(); window.clearTimeout(timer); };
  }, [rpc, accountId, term, items]);

  const sortedItems = useMemo(
    () => [...items].sort((a, b) => Date.parse(b.metadata?.downloadedAt ?? b.createdAt) - Date.parse(a.metadata?.downloadedAt ?? a.createdAt)),
    [items],
  );
  const recentIds = useMemo(() => {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const candidates = watchItemIds ? sortedItems.filter(i => watchItemIds.has(i.id)) : sortedItems;
    const withinWeek = candidates.filter(i => Date.parse(i.metadata?.downloadedAt ?? i.createdAt) >= cutoff);
    const base = withinWeek.length > 0 ? withinWeek : candidates.slice(0, 12);
    return new Set(base.map(i => i.id));
  }, [sortedItems, watchItemIds]);

  const peerCount = useMemo(() => items.filter(i => i.category === 'peer').length, [items]);
  const baseList = tab === 'recent' ? sortedItems.filter(i => recentIds.has(i.id)) : sortedItems;

  const shown = baseList.filter(item =>
    (filter === 'all' || item.category === filter) &&
    (!onlyWithImages || (item.latestImageCount ?? 0) > 0) &&
    (!term ||
      (matches?.term === term && matches.ids.has(item.id)) ||
      [item.title, ...item.sources.flatMap(s => [s.name, s.path])].some(v => v.toLowerCase().includes(term))),
  );
  const selected = shown.find(item => item.id === chosen) ?? shown[0];

  const pickedItems = useMemo(
    () => picks.flatMap(pick => {
      const item = items.find(i => i.id === pick.id);
      return item ? [{ id: item.id, version: pick.version, title: item.title, rights: item.rights }] : [];
    }),
    [picks, items],
  );

  function select(id: string) {
    setChosen(id);
    const panel = detailPane.current;
    if (panel && getComputedStyle(panel.parentElement!).gridTemplateColumns.split(' ').length === 1) {
      panel.scrollIntoView?.({ block: 'start' });
    }
  }

  function togglePick(id: string, version: number) {
    setPicks(prev => prev.some(pick => pick.id === id) ? prev.filter(pick => pick.id !== id) : [...prev, { id, version }]);
  }

  function sendPickedToWorkspace() {
    if (pickedItems.length === 0) return;
    if (!writePrefillMaterials(accountId, pickedItems)) {
      setNotice('浏览器无法暂存所选素材，请检查会话存储后重试。');
      return;
    }
    navigate({ kind: 'compose', entry: 'materials' });
  }

  function showChanges(message: string, id?: string) {
    setChosen(id ?? ''); setQuery(''); setFilter('all'); setOnlyWithImages(false); setNotice(message); setDialog(null);
  }

  function updateItem(item: LibraryDetail) {
    setItems(old => old.some(r => r.id === item.id) ? old.map(r => r.id === item.id ? item : r) : [item, ...old]);
  }

  function handleDirectoryUsed(dir: string) {
    setWatchDir(dir);
  }

  return (
    <main className="cs-home lb-page" aria-label="资料库">
      <Heading>
        <div className="lb-actions">
          <StudioButton disabled={loading || !!error} onClick={() => setDialog('link')}>
            <Icon name="link" size={16} />登记飞书链接
          </StudioButton>
          <StudioButton disabled={loading || !!error} onClick={() => setDialog('import')}>
            <Icon name="folder" size={16} />导入本地资料
          </StudioButton>
        </div>
      </Heading>

      <section className="lb-command-bar" aria-label="素材视图与固定采集目录">
        <div className="lb-view-tabs" role="tablist" aria-label="素材库视图">
          <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'lb-view-tab active' : 'lb-view-tab'}
            onClick={() => setTab('all')}>
            全部素材 <span>{items.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === 'recent'} className={tab === 'recent' ? 'lb-view-tab active' : 'lb-view-tab'}
            onClick={() => setTab('recent')}>
            最近采集 <span>{recentIds.size}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === 'peer'} className={tab === 'peer' ? 'lb-view-tab active' : 'lb-view-tab'}
            onClick={() => setTab('peer')}>
            同行研究 <span>{peerCount}</span>
          </button>
        </div>

        <div className="lb-watch-bar">
          <button
            type="button"
            className="lb-watch-pill"
            disabled={loading || !!error}
            title={watchDir ? `已记忆采集目录：${watchDir}（点击更换或导入）` : '设置 EasyWechatDownload 固定下载目录'}
            onClick={() => setDialog('watch')}
          >
            <span className="lb-watch-tag">采集目录</span>
            <span className="lb-watch-path">{watchDir || '未设置（点此指定 EasyWechatDownload 目录）'}</span>
          </button>
          {watchDir && (
            <StudioButton
              disabled={loading || !!error}
              onClick={() => setDialog('scan')}
            >
              <Icon name="refresh-cw" size={12} />扫描新文章
            </StudioButton>
          )}
        </div>
      </section>

      {notice && <div className="lb-notice" role="status">{notice}</div>}
      {error && <div className="lb-alert" role="alert">{error} <StudioButton onClick={() => setLoad(n => n + 1)}>重新读取</StudioButton></div>}

      {tab === 'peer' ? (
        <PeerResearchWorkspace
          accountId={accountId}
          rpc={rpc}
          embedded
          initialId={peerFocusId}
          onRequestImport={() => { setTab('all'); setDialog('import'); }}
        />
      ) : (
        <>
          <div className="lb-filter-bar">
            <nav className="lb-filters" aria-label="按资产类别筛选">
              {categoryOptions.map(cat => (
                <button key={cat} type="button" aria-pressed={filter === cat} onClick={() => setFilter(cat)}>
                  {cat === 'all' ? '全部' : categories[cat]}
                  <span>{cat === 'all' ? baseList.length : baseList.filter(i => i.category === cat).length}</span>
                </button>
              ))}
            </nav>
            <button
              type="button"
              className={onlyWithImages ? 'lb-img-toggle active' : 'lb-img-toggle'}
              aria-pressed={onlyWithImages}
              onClick={() => setOnlyWithImages(v => !v)}
            >
              <Icon name="image" size={12} />仅看含图
            </button>
          </div>

          <div className="lb-grid">
            <section className="lb-panel lb-list-panel" aria-label="资料清单">
              <div className="lb-pane-title">
                <h2>{tab === 'recent' ? '最近采集文章' : '资料清单'}</h2>
                <small>{shown.length} 份资料</small>
              </div>
              <div className="lb-search-wrap">
                <label className="lb-search">
                  <Icon name="search" size={16} />
                  <input
                    type="search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    aria-label="搜索资料"
                    maxLength={200}
                    placeholder="搜索资料名称、来源或正文"
                  />
                </label>
              </div>
              <div className="lb-rows-scroll">
                {shown.map(item => {
                  const checked = pickedIds.includes(item.id);
                  const pickable = item.latestVersion > 0 && item.rights.local;
                  const isViewing = item.id === selected?.id;
                  return (
                    <div
                      key={item.id}
                      className={
                        'lb-row-shell' +
                        (checked ? ' picked' : '') +
                        (isViewing ? ' viewing' : '')
                      }
                    >
                      <input
                        type="checkbox"
                        className="lb-pick-check"
                        checked={checked}
                        disabled={!pickable}
                        aria-label={(checked ? '取消勾选 ' : '勾选 ') + item.title}
                        title={pickable ? '勾选后可多篇带入创作工作台' : '链接待读取，暂不可带入工作台'}
                        onChange={() => togglePick(item.id, item.latestVersion)}
                      />
                      <button
                        type="button"
                        className="lb-row"
                        aria-pressed={item.id === selected?.id}
                        onClick={() => select(item.id)}
                      >
                        <span className="lb-row-text">
                          <strong>{item.title}</strong>
                          <small>
                            {item.metadata?.publisher ?? item.sources.find(s => s.version === item.latestVersion)?.name ?? item.sources[0]?.name} · {formatOf(item)}
                            {!!item.latestImageCount && ' · ' + item.latestImageCount + ' 图'} · {item.metadata?.downloadedAt ? '下载 ' + item.metadata.downloadedAt : '入库 ' + dateText(item.createdAt).slice(5)}
                          </small>
                        </span>
                        <span className="lb-tag" data-type={item.kind}>
                          {item.kind === 'feishu' && !item.latestVersion ? '已登记' : categories[item.category]}
                        </span>
                      </button>
                    </div>
                  );
                })}
                {loading && <p className="lb-empty" role="status">正在读取资料…</p>}
                {!loading && !error && !shown.length && (
                  <p className="lb-empty">
                    {items.length ? '没有匹配的资料。可以修改关键词或切换类别。' : '当前账号还没有资料。可导入本地资料或登记飞书链接。'}
                  </p>
                )}
              </div>

              <div className={pickedItems.length > 0 ? 'lb-tray active' : 'lb-tray'}>
                <div className="lb-tray-meta">
                  <div className="lb-tray-top">
                    <strong>{pickedItems.length > 0 ? `已选 ${pickedItems.length} 篇素材` : '勾选 1 篇或多篇素材'}</strong>
                    {pickedItems.length > 0 && (
                      <button type="button" className="lb-tray-clear" onClick={() => setPicks([])}>清空</button>
                    )}
                  </div>
                  <small>带入创作工作台生成标题或改写</small>
                </div>
                <StudioButton primary disabled={pickedItems.length === 0} onClick={sendPickedToWorkspace}>
                  带入创作工作台 <Icon name="arrow-right" size={12} />
                </StudioButton>
              </div>
            </section>

            <section ref={detailPane} className="lb-panel lb-detail" aria-label="资料详情">
              {selected ? (
                <LibraryRecord
                  key={selected.id + '/' + selected.revision}
                  item={selected}
                  accountId={accountId}
                  rpc={rpc}
                  isPicked={pickedIds.includes(selected.id)}
                  onTogglePick={version => togglePick(selected.id, version)}
                  onOpenPeer={id => { setPeerFocusId(id); setTab('peer'); }}
                  saved={(item, message) => { updateItem(item); setNotice(message ?? '已保存这份资料的使用权限。'); }}
                />
              ) : (
                <p className="lb-empty">选中资料后可查看正文、配套图片与权限。</p>
              )}
            </section>
          </div>
        </>
      )}

      {(dialog === 'import' || dialog === 'watch' || dialog === 'scan') && (
        <ImportDirectory
          accountId={accountId}
          rpc={rpc}
          initialDirectory={dialog === 'import' ? '' : watchDir}
          remember={dialog === 'watch'}
          autoScan={dialog === 'scan'}
          onDirectoryUsed={handleDirectoryUsed}
          close={() => setDialog(null)}
          done={(list, message) => {
            const first = list.items.find(i => !items.some(old => old.id === i.id && old.revision === i.revision));
            setItems(list.items); setWatchItemIds(list.watchItemIds && new Set(list.watchItemIds)); showChanges(message, first?.id ?? selected?.id);
          }}
        />
      )}
      {dialog === 'link' && (
        <RegisterFeishu
          accountId={accountId}
          rpc={rpc}
          close={() => setDialog(null)}
          done={item => { updateItem(item); showChanges('已打开飞书来源记录。', item.id); }}
        />
      )}
    </main>
  );
}
