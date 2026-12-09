import { matchingLayout, type AppliedLayout } from '../../shared/article-layout';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountProfile } from '@/shared/accounts';
import type { DeliveryList, DeliveryView } from '@/shared/delivery';
import type { WewriteRpc } from '../lib/rpc';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { Card, Empty, StudioButton } from './ui';
import { DeliveryStatusBar } from './DeliveryStatusBar';
import { VisualLayoutPanel } from './VisualLayoutPanel';
import { VisualCardPanel, type CardSet } from './VisualCardPanel';
import { VisualArtPanel } from './VisualArtPanel';
import { defaultLayout, specimen, allVisualThemes, type LayoutOptions } from './VisualArticle';
import { planCards } from './VisualCards';
import { loadVisualEdit, saveVisualEdit } from './VisualLocal';
import './VisualStudio.css';

type Tab = 'layout' | 'cards' | 'art';
type Props = { articleId?: string; initialTab?: Tab };

function selectSource(rows: DeliveryList['items'], id: string) {
  return id
    ? rows.find((row) => row.id === id)
    : rows.find((row) => row.approved && row.visualAllowed) ?? rows.find((row) => row.approved) ?? rows[0];
}

export function VisualStudioPage({ articleId, initialTab = 'layout' }: Props) {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const active = directory.accounts.find((a) => a.account_id === directory.current && a.status === 'active');
  if (!active) {
    return (
      <main className="cs-home vs-page" aria-label="视觉工作室">
        <header className="cs-heading">
          <div>
            <h1>视觉工作室</h1>
            <p>围绕当前账号已审母稿，统一完成公众号 8 套主题排版、1080×1440 图文卡片编排与 AI 视觉素材生成。</p>
          </div>
        </header>
        <Card title="选择工作账号">
          <Empty icon="users">选定业务账号后，即可使用该账号的已审母稿、品牌图层与默认公众号主题。</Empty>
          <StudioButton primary onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton>
        </Card>
      </main>
    );
  }
  return (
    <VisualWorkspace
      key={[active.account_id, articleId, initialTab].join('/')}
      account={active}
      rpc={strategyRpc}
      articleId={articleId}
      initialTab={initialTab}
    />
  );
}

function VisualWorkspace({
  account,
  rpc,
  articleId,
  initialTab = 'layout',
}: Props & { account: AccountProfile; rpc: WewriteRpc }) {
  const { navigate } = useStore();
  const { mutate } = useAccountContext()!;
  const accountId = account.account_id;
  const [tab, setTab] = useState<Tab>(initialTab);
  const [sourceId, setSourceId] = useState(articleId || '');
  const [articles, setArticles] = useState<DeliveryList['items']>();
  const [view, setView] = useState<DeliveryView>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const defaults = useMemo<LayoutOptions>(
    () => ({
      ...defaultLayout,
      theme: account.layoutTheme ?? defaultLayout.theme,
    }),
    [account.layoutTheme],
  );
  const [demoOptions, setDemoOptions] = useState(defaults);
  const load = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    load.current?.abort();
    const request = new AbortController();
    load.current = request;
    try {
      const list = await rpc.call<DeliveryList>('delivery/list', { account_id: accountId, purpose: 'visual' }, request.signal);
      if (request.signal.aborted) return;
      const selected = selectSource(list.items, sourceId);
      setArticles(list.items);
      if (!selected?.approved || !selected.visualAllowed) {
        setView(undefined);
        setError('');
        return;
      }
      setView((old) => (old?.sourceVersion === selected.sourceVersion && old.article.id === selected.id ? old : undefined));
      const current = await rpc.call<DeliveryView>(
        'delivery/read',
        { account_id: accountId, purpose: 'visual', articleId: selected.id },
        request.signal,
      );
      if (request.signal.aborted) return;
      if (
        !current.approved ||
        current.account_id !== accountId ||
        current.article.id !== selected.id ||
        current.sourceVersion !== selected.sourceVersion
      ) {
        throw Error('母稿的签核版本已变化，请重新读取。');
      }
      setView(current);
      setError('');
    } catch (e) {
      if (!request.signal.aborted) {
        setView(undefined);
        setArticles(undefined);
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  }, [accountId, rpc, sourceId]);

  useEffect(() => {
    void refresh();
    const focused = () => {
      if (document.visibilityState !== 'hidden') void refresh();
    };
    const timer = window.setInterval(focused, 15000);
    window.addEventListener('focus', focused);
    document.addEventListener('visibilitychange', focused);
    return () => {
      load.current?.abort();
      clearInterval(timer);
      window.removeEventListener('focus', focused);
      document.removeEventListener('visibilitychange', focused);
    };
  }, [refresh]);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const currentSource = useRef(view);
  currentSource.current = view;

  async function verify() {
    if (!view || !mounted.current) throw Error('请选择当前账号的已审母稿。');
    const fresh = await rpc.call<DeliveryView>('delivery/read', {
      account_id: accountId,
      articleId: view.article.id,
      purpose: 'visual',
    });
    if (
      !mounted.current ||
      currentSource.current?.article.id !== view.article.id ||
      !fresh.approved ||
      fresh.account_id !== accountId ||
      fresh.article.id !== view.article.id ||
      fresh.sourceVersion !== view.sourceVersion
    ) {
      if (mounted.current) void refresh();
      throw Error('母稿或使用权限已变化，请重新选择签核版本。');
    }
  }

  async function remember(options: LayoutOptions) {
    try {
      await mutate('accounts/layoutTheme', { id: accountId, theme: options.theme, expected: account.layoutTheme ?? null });
      setNotice('已保存当前账号的新稿默认风格。');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '默认风格未保存，请重试。');
    }
  }

  const selected = selectSource(articles ?? [], sourceId);

  const reviewBadge = !selected
    ? { cls: 'vs-badge vs-badge--neutral', text: '无母稿' }
    : selected.reviewState === 'blocked'
      ? { cls: 'vs-badge vs-badge--err', text: '来源撤权 / 阻断' }
      : selected.approved
        ? { cls: 'vs-badge vs-badge--ok', text: '母稿已签核' }
        : selected.reviewState === 'changes'
          ? { cls: 'vs-badge vs-badge--warn', text: '需修改' }
          : selected.reviewState === 'stale'
            ? { cls: 'vs-badge vs-badge--warn', text: '版本变化 · 需重签' }
            : { cls: 'vs-badge vs-badge--warn', text: '待人工审核' };

  const authBadge = !selected
    ? { cls: 'vs-badge vs-badge--neutral', text: '尚未关联母稿', note: '先创作或导入母稿，主题页支持浏览示例' }
    : selected.reviewState === 'blocked'
      ? { cls: 'vs-badge vs-badge--err', text: '引用来源权限受限', note: '请先在资料库核对来源查阅与引用许可' }
      : !selected.approved
        ? { cls: 'vs-badge vs-badge--warn', text: '待审核后核验授权', note: '完成人工事实签核后才可导出正式成品' }
        : selected.visualRestriction === 'source'
          ? { cls: 'vs-badge vs-badge--warn', text: '已签核 · 待核对视觉授权', note: '母稿已签核不代表已获得视觉生成授权' }
          : !selected.visualAllowed
            ? { cls: 'vs-badge vs-badge--warn', text: '已签核 · 未获视觉生成授权', note: '母稿已签核，引用资料尚未开启「用于视觉生成」' }
            : { cls: 'vs-badge vs-badge--ok', text: '引用与视觉生成均已授权', note: '已满足正式排版、卡片导出与 AI 配图门禁' };

  const sourceStatus = !selected
    ? sourceId
      ? '此账号中找不到所选母稿。'
      : '当前账号还没有可制作的母稿。可在「公众号排版」先浏览 8 套主题示例，或前往文章生产导入/创作母稿。'
    : selected.reviewState === 'blocked'
      ? '所引用来源的本地查阅或使用许可已变化（撤权/阻断），请先到资料库与事实审核核对。'
      : !selected.approved
        ? '当前母稿版本尚未完成人工事实审核与签核，签核后即可解锁正式排版、图文卡片与 AI 视觉素材。'
        : selected.visualRestriction === 'source'
          ? '母稿已签核，但引用来源的版本或「对外引用 / 用于视觉生成」授权尚未就绪（母稿签核不等于自动获得视觉授权）。'
          : !selected.visualAllowed
            ? '母稿已签核，但所引用资料尚未开启「用于视觉生成」授权；请前往资料库开启授权后再制作。'
            : '正在载入已审母稿…';

  const hintTone =
    selected?.reviewState === 'blocked'
      ? 'vs-hint vs-hint--err'
      : selected
        ? 'vs-hint vs-hint--warn'
        : 'vs-hint vs-hint--neutral';

  return (
    <main className="cs-home vs-page" aria-label="视觉工作室">
      <header className="cs-heading">
        <div>
          <h1>视觉工作室</h1>
          <p>围绕当前账号已审母稿，统一完成公众号 8 套主题排版、1080×1440 图文卡片编排与 AI 视觉素材生成。</p>
        </div>
        <StudioButton onClick={() => void refresh()}>
          <Icon name="refresh-cw" size={16} />
          <span>刷新母稿状态</span>
        </StudioButton>
      </header>

      {/* B01：统一视觉工作室子页签 */}
      <nav className="vs-tabs" aria-label="创作工具">
        <button type="button" aria-pressed={tab === 'layout'} onClick={() => setTab('layout')}>
          <Icon name="layout-template" size={16} />
          <span>公众号排版</span>
        </button>
        <button type="button" aria-pressed={tab === 'cards'} onClick={() => setTab('cards')}>
          <Icon name="image" size={16} />
          <span>图文卡片</span>
        </button>
        <button type="button" aria-pressed={tab === 'art'} onClick={() => setTab('art')}>
          <Icon name="sparkles" size={16} />
          <span>AI 视觉素材</span>
        </button>
      </nav>

      {/* B02：母稿与授权状态概览条 */}
      <section className="vs-strip" aria-label="母稿与视觉授权状态">
        <div className="vs-stat">
          <span className="vs-stat-label">当前账号</span>
          <span className="vs-stat-value">{account.name}</span>
          <span className="vs-stat-note">默认主题：{account.layoutTheme ?? defaultLayout.theme}</span>
        </div>
        <div className="vs-stat">
          <label className="vs-stat-label" htmlFor="vs-source-select">当前母稿</label>
          <select
            id="vs-source-select"
            className="vs-source-select"
            aria-label="母稿"
            value={selected?.id || ''}
            onChange={(e) => {
              setView(undefined);
              setNotice('');
              setSourceId(e.target.value);
            }}
          >
            {!selected && <option value="">请选择母稿（暂无）</option>}
            {articles?.map((a) => (
              <option key={a.id} value={a.id}>{a.title}</option>
            ))}
          </select>
        </div>
        <div className="vs-stat">
          <span className="vs-stat-label">母稿与排版版本</span>
          <span className="vs-stat-value" data-testid="vs-readable-version">
            {selected
              ? `第 v${selected.versionNumber ?? view?.statusSummary?.versionNumber ?? 1} 版 · 排版 r${view?.layout?.revision ?? selected.layoutRevision ?? 0}`
              : '—'}
          </span>
          <span className="vs-stat-note">
            {selected ? `指纹 ${selected.sourceVersion.slice(0, 8)} · 与签核实时校验` : '导入后自动生成版本'}
          </span>
        </div>
        <div className="vs-stat">
          <span className="vs-stat-label">人工审核状态</span>
          <span className={reviewBadge.cls}>{reviewBadge.text}</span>
          <span className="vs-stat-note">正式导出前必须签核</span>
        </div>
        <div className="vs-stat">
          <span className="vs-stat-label">引用与视觉生成授权</span>
          <span className={authBadge.cls}>{authBadge.text}</span>
          <span className="vs-stat-note">{authBadge.note}</span>
        </div>
      </section>

      {notice && <p role="status" className="vs-status">{notice}</p>}
      {error && (
        <p role="alert" className="vs-status vs-status--err">
          <span>{error}</span>
          <StudioButton onClick={() => void refresh()}>重新读取</StudioButton>
        </p>
      )}
      {!articles && !error && <p role="status" className="vs-hint vs-hint--neutral">正在核对当前账号的母稿与视觉授权…</p>}

      {articles && !view && (
        <div className={hintTone} role="status">
          <div className="vs-hint-body">
            <strong>{selected ? '当前母稿尚未满足视觉正式制作条件' : '当前账号暂无母稿'}</strong>
            <small>{sourceStatus}</small>
          </div>
          <div className="vs-actions">
            {!selected ? (
              <StudioButton primary onClick={() => navigate({ kind: 'home' })}>前往文章生产</StudioButton>
            ) : null}
            <StudioButton onClick={() => navigate({ kind: 'review', articleId: selected?.id })}>进入事实审核</StudioButton>
            {(selected?.reviewState === 'blocked' || (selected?.approved && !selected.visualAllowed)) && (
              <StudioButton primary onClick={() => navigate({ kind: 'library' })}>前往资料库核对授权</StudioButton>
            )}
            {selected && selected.reviewState !== 'blocked' && (
              <StudioButton onClick={() => navigate({ kind: 'article', id: selected.id })}>编辑原稿</StudioButton>
            )}
          </div>
        </div>
      )}

      {view ? (
        <ApprovedStudio
          key={accountId + '/' + view.article.id + '/' + view.sourceVersion}
          rpc={rpc}
          account={account}
          view={view}
          tab={tab}
          onSwitchTab={setTab}
          defaults={defaults}
          verify={verify}
          remember={remember}
          notify={setNotice}
          onRefresh={() => void refresh()}
          onOpenLibrary={() => navigate({ kind: 'library' })}
          onOpenReview={() => navigate({ kind: 'review', articleId: view.article.id })}
        />
      ) : selected || sourceId ? null : tab === 'layout' ? (
        <VisualLayoutPanel
          article={specimen}
          brand="阅读笔记"
          options={demoOptions}
          change={setDemoOptions}
          defaultTheme={defaults.theme}
          remember={() => remember(demoOptions)}
          notify={setNotice}
        />
      ) : tab === 'cards' ? (
        <Card title="图文卡片（1080 × 1440）">
          <Empty icon="image">母稿签核并具备视觉生成授权后，可自动拆分为 1–10 张卡片，逐张编辑与下载 PNG / ZIP。</Empty>
          <div className="vs-actions">
            <StudioButton primary onClick={() => navigate({ kind: 'home' })}>前往文章生产导入或创作</StudioButton>
          </div>
        </Card>
      ) : (
        <Card title="AI 视觉素材">
          <Empty icon="sparkles">完成母稿签核与视觉授权后，可在此基于已审原句与指定图像模型生成配图，并应用到任意卡片。</Empty>
          <div className="vs-actions">
            <StudioButton onClick={() => navigate({ kind: 'settings', section: 'images' })}>查看图像模型配置</StudioButton>
            <StudioButton primary onClick={() => navigate({ kind: 'home' })}>前往文章生产</StudioButton>
          </div>
        </Card>
      )}
    </main>
  );
}

type LocalEdits = { layout: LayoutOptions; set: CardSet };

function ApprovedStudio({
  rpc,
  account,
  view,
  tab,
  onSwitchTab,
  defaults,
  verify,
  remember,
  notify,
  onRefresh,
  onOpenLibrary,
  onOpenReview,
}: {
  rpc: WewriteRpc;
  account: AccountProfile;
  view: DeliveryView;
  tab: Tab;
  onSwitchTab(next: Tab): void;
  defaults: LayoutOptions;
  verify(): Promise<void>;
  remember(options: LayoutOptions): void;
  notify(message: string): void;
  onRefresh(): void;
  onOpenLibrary(): void;
  onOpenReview(): void;
}) {
  const key = [account.account_id, view.article.id, view.sourceVersion].join('/');
  const excerpts = useMemo(() => {
    const text = view.article.markdown.split(/\r?\n/).map((line) => line.trim().replace(/^#{1,6}\s+/, ''));
    return [...new Set(text.filter(Boolean).flatMap((line) => line.match(/[^。！？]{1,399}[。！？]?/gu) ?? []))].slice(0, 120);
  }, [view.article.markdown]);

  const plans = useMemo(() => {
    const review = view.reviews.findLast((r) => r.sourceVersion === view.sourceVersion && r.decision === 'approved');
    return planCards(view.article, review?.claims);
  }, [view]);

  const [edits, setEdits] = useState<LocalEdits>(() => ({
    layout: view.layout ?? { ...defaults, theme: allVisualThemes.some((t) => t.id === view.article.theme) ? view.article.theme : defaults.theme },
    set: { cards: plans.slice(0, 10), style: { profile: 'authority', accent: '', brand: account.name, footer: account.name } },
  }));
  const [loaded, setLoaded] = useState(false);
  const [artCardIndex, setArtCardIndex] = useState(0);
  const [appliedOverride, setAppliedOverride] = useState<AppliedLayout | undefined>(view.layout);
  const [localActionNote, setLocalActionNote] = useState('');
  const edited = useRef(false);
  const layoutTouched = useRef(false);
  const applied = appliedOverride && (!view.layout || appliedOverride.revision >= view.layout.revision) ? appliedOverride : view.layout;
  useEffect(() => {
    setAppliedOverride(view.layout);
  }, [view.layout?.revision, key]);
  useEffect(() => {
    if (!applied) return;
    setEdits(old => {
      if (matchingLayout(old.layout,applied)) layoutTouched.current=false;
      return layoutTouched.current ? old : {...old,layout:applied};
    });
  },[applied?.revision, key]);

  useEffect(() => {
    let active = true;
    loadVisualEdit<LocalEdits>(key)
      .then((saved) => {
        if (active && saved?.set.cards.length && saved.set.cards.length <= 10 && allVisualThemes.some((t) => t.id === saved.layout.theme)) {
          setEdits(current => ({...current,set:saved.set}));
        }
      })
      .catch(() => {
        if (active) notify('本机草稿存储不可用，仍可编辑与导出。');
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [key, notify]);

  useEffect(() => {
    if (loaded && edited.current) {
      void saveVisualEdit(key, edits).catch(() => notify('本机草稿保存失败，请导出留存。'));
    }
  }, [key, edits, loaded, notify]);

  if (!loaded) return <p role="status" className="vs-hint vs-hint--neutral">正在载入逐篇视觉设置…</p>;

  const scope = { account_id: account.account_id, articleId: view.article.id, sourceVersion: view.sourceVersion };
  const isTrial = !applied?.revision || !matchingLayout(applied, edits.layout);

  if (tab === 'layout') {
    return (
      <>
        <DeliveryStatusBar view={view} appliedLayout={applied} isTrial={isTrial} localActionNote={localActionNote} />
        <VisualLayoutPanel
          rpc={rpc}
          scope={scope}
          applied={applied}
          article={view.article}
          brand={account.name}
          options={edits.layout}
          defaultTheme={defaults.theme}
          change={(layout) => {
            layoutTouched.current = true;
            edited.current = true;
            setEdits((old) => ({ ...old, layout }));
          }}
          remember={() => remember(edits.layout)}
          verify={verify}
          notify={notify}
          onApplied={(saved) => {
            setAppliedOverride(saved);
            layoutTouched.current = false;
            setEdits((old) => ({ ...old, layout: { theme: saved.theme, fontSize: saved.fontSize, lineHeight: saved.lineHeight } }));
            onRefresh();
          }}
          onOutputRecorded={(kind) => {
            setLocalActionNote(kind === 'clipboard' ? '本机已写入剪贴板，请至公众号后台粘贴核对' : '本机已下载完整 HTML 文件');
            onRefresh();
          }}
          onRefresh={onRefresh}
          onOpenLibrary={onOpenLibrary}
          onOpenReview={onOpenReview}
        />
      </>
    );
  }

  if (tab === 'cards') {
    return (
      <VisualCardPanel
        value={edits.set}
        update={(fn) => {
          edited.current = true;
          setEdits((old) => ({ ...old, set: fn(old.set) }));
        }}
        plans={plans}
        excerpts={excerpts}
        scope={scope}
        rpc={rpc}
        verify={verify}
        notify={notify}
      />
    );
  }

  const safeIndex = Math.min(artCardIndex, Math.max(0, edits.set.cards.length - 1));
  const targetCard = edits.set.cards[safeIndex];

  return (
    <VisualArtPanel
      mode="standalone"
      key={targetCard?.id || safeIndex}
      scope={scope}
      rpc={rpc}
      excerpts={excerpts}
      placement={targetCard?.placement || 'illustration'}
      cards={edits.set.cards}
      selectedCardIndex={safeIndex}
      onSelectCardIndex={setArtCardIndex}
      currentImage={targetCard?.image}
      onOpenCardsTab={() => onSwitchTab('cards')}
      apply={(url) => {
        edited.current = true;
        setEdits((old) => ({
          ...old,
          set: {
            ...old.set,
            cards: old.set.cards.map((c, idx) => (idx === safeIndex ? { ...c, image: url } : c)),
          },
        }));
      }}
      notify={notify}
    />
  );
}
