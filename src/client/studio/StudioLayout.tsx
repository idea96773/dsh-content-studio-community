import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useStore } from '../store';
import type { Route } from '../lib/router';
import { Icon, type IconName } from '../components/Icon';
import { useCloseStudio } from '../chat/native-planning-chat';
import { useAccountContext } from './account-context';
import { studioModels } from './selectors';
import { Badge, PlannedDialog, StudioButton, StudioField, StudioModal } from './ui';
import './studio.css';

type Entry = { label: string; icon: IconName; route?: Route };
const home: Entry = { label: '创作工作台', icon: 'pen-line', route: { kind: 'dashboard' } };
const settings: Entry = { label: '模型与设置', icon: 'settings', route: { kind: 'settings' } };
const sections: { name: string; items: Entry[] }[] = [
  {
    name: '创作生产',
    items: [
      home,
      { label: '全部稿件', icon: 'file-text', route: { kind: 'home' } },
      { label: '智能配图', icon: 'image', route: { kind: 'visual' } },
      { label: '多渠道分发', icon: 'send', route: { kind: 'delivery' } },
    ],
  },
  {
    name: '发现与素材',
    items: [
      { label: '选题中心', icon: 'flame', route: { kind: 'topic-center' } },
      { label: '素材库', icon: 'folder', route: { kind: 'library' } },
    ],
  },
  {
    name: '计划与账号',
    items: [
      { label: '内容排期', icon: 'calendar-clock', route: { kind: 'schedule' } },
      { label: '账号管理', icon: 'users', route: { kind: 'accounts' } },
      { label: '数据复盘', icon: 'history', route: { kind: 'feedback' } },
    ],
  },
];
const secondaryItems: Entry[] = [
  { label: '账号策划', icon: 'list-checks', route: { kind: 'strategy' } },
  { label: '标题实验室', icon: 'file-pen', route: { kind: 'titles' } },
  { label: '同行研究', icon: 'search', route: { kind: 'peer-research' } },
  { label: '视觉工作室', icon: 'palette', route: { kind: 'visual' } },
  { label: '多平台分发', icon: 'send', route: { kind: 'delivery' } },
  { label: 'Skill管理', icon: 'settings', route: { kind: 'skills' } },
];
const entries = [...sections.flatMap((s) => s.items), ...secondaryItems, settings];
function activeLabel(route: Route) {
  if (route.kind === 'hotspots') return '选题中心';
  if (route.kind === 'launch') return '账号策划';
  if (route.kind === 'compose') return home.label;
  if (route.kind === 'visual') return '智能配图';
  if (route.kind === 'delivery') return '多渠道分发';
  if (['article', 'articles', 'writing-brief', 'review', 'layout'].includes(route.kind)) return '全部稿件';
  return entries.find((e) => e.route?.kind === route.kind)?.label ?? home.label;
}

const AUTO_COLLAPSE_WIDTH = 1120;
const NAV_PREF_KEY = 'dsh-studio.nav-collapsed';
type NavPref = 'yes' | 'no' | null;

function readNavPref(): NavPref {
  try {
    const raw = window.sessionStorage.getItem(NAV_PREF_KEY);
    return raw === 'yes' || raw === 'no' ? raw : null;
  } catch {
    return null;
  }
}

function AccountSelectControl({
  inRail,
  collapsed,
}: {
  inRail?: boolean;
  collapsed?: boolean;
}) {
  const accounts = useAccountContext();
  const { toast } = useStore();
  if (!accounts) return null;
  const activeAccounts = accounts.directory.accounts.filter((a) => a.status === 'active');
  const currentAcct = activeAccounts.find((a) => a.account_id === accounts.directory.current);
  const initial = (currentAcct?.name ?? '原').slice(0, 1);
  const switchAccount = async (id: string) => {
    try {
      await accounts.mutate?.('accounts/select', {
        id: id || null,
        expected: accounts.directory.current,
      });
    } catch (e) {
      toast?.push({
        kind: 'error',
        title: '账号切换失败',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  };
  if (inRail && collapsed) {
    return (
      <div className="cs-acct-dot" title={currentAcct ? `${currentAcct.name}（${currentAcct.platform || '公众号'}）` : '原工作区'}>
        {initial}
      </div>
    );
  }
  if (inRail) {
    return (
      <div className="cs-acct-card">
        <span className="cs-acct-av" aria-hidden="true">{initial}</span>
        <div className="cs-acct-meta">
          <select
            aria-label="当前工作账号"
            title="在此 Harness 工作区内选择工作账号"
            className="cs-acct-select"
            disabled={accounts.busy}
            value={accounts.directory.current ?? ''}
            onChange={(e) => void switchAccount(e.target.value)}
          >
            <option value="">原工作区</option>
            {activeAccounts.map((a) => (
              <option key={a.account_id} value={a.account_id}>
                {a.name}
              </option>
            ))}
          </select>
          <span className="cs-acct-sub">{currentAcct ? `${currentAcct.platform || '微信公众号'}` : '全局默认工作区'}</span>
        </div>
      </div>
    );
  }
  return (
    <StudioField label="账号范围">
      <select
        aria-label="当前工作账号"
        title="在此 Harness 工作区内选择工作账号"
        disabled={accounts.busy}
        value={accounts.directory.current ?? ''}
        onChange={(e) => void switchAccount(e.target.value)}
      >
        <option value="">原工作区</option>
        {activeAccounts.map((a) => (
          <option key={a.account_id} value={a.account_id}>
            {a.name}
          </option>
        ))}
      </select>
    </StudioField>
  );
}

function StudioNavigation({
  collapsed,
  showRailAccount,
  onToggle,
  onSelect,
  active,
}: {
  collapsed: boolean;
  showRailAccount: boolean;
  onToggle(): void;
  onSelect(entry: Entry): void;
  active: string;
}) {
  const id = useId();
  function item(e: Entry) {
    return (
      <button
        key={e.label}
        type="button"
        className={!e.route ? 'cs-entry cs-entry--planned' : 'cs-entry'}
        onClick={() => onSelect(e)}
        aria-current={active === e.label ? 'page' : undefined}
        aria-label={collapsed ? e.label : undefined}
        title={collapsed ? e.label : undefined}
        data-tooltip={e.label}
        data-testid={e.route ? 'studio-nav-' + e.route.kind : undefined}
      >
        <Icon name={e.icon} size={16} />
        <span className="cs-entry__label">{e.label}</span>
        {!e.route && !collapsed && <small className="cs-plan-pill">规划中</small>}
      </button>
    );
  }
  return (
    <aside className="cs-nav" aria-label="Content Studio 业务导航" data-closed={collapsed}>
      <div className="cs-brand">
        <i aria-hidden="true">C</i>
        {!collapsed && <b>Content Studio</b>}
        <button
          type="button"
          onClick={onToggle}
          aria-controls={id}
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开业务导航' : '收起业务导航'}
          title={collapsed ? '展开业务导航' : '收起业务导航'}
        >
          <Icon name="panel-left" size={16} />
        </button>
      </div>
      {showRailAccount && <AccountSelectControl inRail collapsed={collapsed} />}
      <div id={id} className="cs-nav-inner">
        <nav aria-label="业务功能">
          {sections.map((s) => (
            <section key={s.name} aria-label={s.name}>
              <h3>{s.name}</h3>
              {s.items.map(item)}
            </section>
          ))}
          <details
            className="cs-nav-more"
            open={secondaryItems.some((entry) => entry.label === active) || undefined}
          >
            <summary>{collapsed ? '更多' : '更多工具'}</summary>
            {secondaryItems.map(item)}
          </details>
        </nav>
        <footer>{item(settings)}</footer>
      </div>
    </aside>
  );
}

function StudioHeader({
  label,
  compact,
  showHeaderAccount,
  onMenu,
  onModels,
  state,
}: {
  label: string;
  compact: boolean;
  showHeaderAccount: boolean;
  onMenu(): void;
  onModels(): void;
  state: string;
}) {
  const closeStudio = useCloseStudio();
  return (
    <header className="cs-mast">
      <div className="cs-crumb">
        {compact && (
          <StudioButton aria-label="打开业务导航" onClick={onMenu}>
            <Icon name="panel-left" size={16} />
          </StudioButton>
        )}
        <span className="cs-crumb-root">Content Studio</span>
        <span className="cs-crumb-sep" aria-hidden="true">/</span>
        <strong className="cs-crumb-cur">{label}</strong>
      </div>
      <div className="cs-controls">
        <button type="button" className="cs-model-pill" onClick={onModels}>
          <span className="cs-model-dot" aria-hidden="true" />
          <span>模型配置 · {state}</span>
        </button>
        {showHeaderAccount && <AccountSelectControl />}
        <button
          type="button"
          className="cs-close"
          title="返回原生会话"
          aria-label="收起写作台"
          data-testid="ww-overlay__close"
          onClick={closeStudio}
        >
          <Icon name="x" size={16} />
        </button>
      </div>
    </header>
  );
}

export function StudioLayout({
  children,
  compact,
  panelWidth,
  generating,
  onProgress,
  focusMode = false,
  production = false,
}: {
  children: ReactNode;
  compact: boolean;
  panelWidth?: number;
  generating: boolean;
  onProgress(): void;
  focusMode?: boolean;
  production?: boolean;
}) {
  const { route, navigate, snapshot } = useStore();
  const currentAccount = useAccountContext()?.directory.current;
  const [manualPref, setManualPref] = useState<NavPref>(readNavPref);
  const deepCanvasRoute =
    route.kind === 'home' || route.kind === 'article' || route.kind === 'visual' || route.kind === 'layout' || route.kind === 'delivery';
  const autoCollapsed =
    (panelWidth !== undefined && panelWidth < AUTO_COLLAPSE_WIDTH) || deepCanvasRoute;
  const collapsed = !compact && (manualPref !== null ? manualPref === 'yes' : autoCollapsed);
  const [drawer, setDrawer] = useState(false);
  const [info, setInfo] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!compact) setDrawer(false);
  }, [compact]);
  useEffect(() => {
    contentRef.current?.querySelector('main')?.scrollTo?.(0, 0);
  }, [route]);
  const models = snapshot.status === 'ready' ? studioModels(snapshot.data) : [];
  const configured = models.filter((m) => m.state !== '未配置');
  const state =
    snapshot.status !== 'ready'
      ? snapshot.status === 'loading'
        ? '读取中'
        : '读取失败'
      : models.some((m) => m.state === '调用异常')
        ? '调用异常'
        : !configured.length
          ? '未配置'
          : models.every((m) => m.state === '已验证')
            ? '已验证'
            : '已配 ' + configured.length + '/' + models.length;
  const label = activeLabel(route);
  const select = (e: Entry) => {
    setDrawer(false);
    if (e.route) navigate(e.route);
    else setInfo(e.label);
  };
  const toggle = () => {
    if (compact) {
      setDrawer(false);
      return;
    }
    const nextPref: 'yes' | 'no' = collapsed ? 'no' : 'yes';
    try {
      window.sessionStorage.setItem(NAV_PREF_KEY, nextPref);
    } catch {
      /* Session storage is optional. */
    }
    setManualPref(nextPref);
  };
  const showRailAccount = !compact && !focusMode;
  const showHeaderAccount = compact || collapsed;
  const nav = (
    <StudioNavigation
      active={label}
      collapsed={!compact && collapsed}
      showRailAccount={showRailAccount}
      onToggle={toggle}
      onSelect={select}
    />
  );
  return (
    <div
      className="cs-shell"
      data-home={['dashboard', 'home', 'articles', 'accounts', 'strategy', 'launch', 'titles', 'library', 'peer-research','writing-brief','review','layout','delivery','feedback','visual','skills','settings','compose'].includes(route.kind) || (['topic-center', 'schedule'].includes(route.kind) && !!currentAccount)}
      data-focus={focusMode ? 'true' : undefined}
      data-production={production ? 'true' : undefined}
      data-testid="studio-shell"
    >
      {!compact && !focusMode && nav}
      <div className="cs-workspace" ref={contentRef}>
        {!focusMode && (
          <StudioHeader
            label={label}
            compact={compact}
            showHeaderAccount={showHeaderAccount}
            state={state}
            onModels={() => setInfo('模型配置')}
            onMenu={() => setDrawer(true)}
          />
        )}
        {generating && (
          <button className="cs-running" onClick={onProgress}>
            查看运行进度
          </button>
        )}
        {children}
      </div>
      <StudioModal
        open={drawer && compact}
        title="业务导航"
        closeLabel="关闭导航"
        onClose={() => setDrawer(false)}
      >
        {nav}
      </StudioModal>
      <PlannedDialog feature={info === '模型配置' ? '' : info} onClose={() => setInfo('')} />
      <StudioModal open={info === '模型配置'} title="模型配置" closeLabel="关闭" onClose={() => setInfo('')}
        footer={<>
          <StudioButton
            onClick={() => {
              setInfo('');
              navigate({ kind: 'settings', section: 'llm' });
            }}
          >
            文本设置
          </StudioButton>
          <StudioButton
            onClick={() => {
              setInfo('');
              navigate({ kind: 'settings', section: 'images' });
            }}
          >
            图片供应商设置
          </StudioButton>
        </>}
      >
        <div className="cs-models">
          <p>验证状态来自本次宿主运行中对应配置的实际调用。</p>
          {models.map((m) => (
            <div key={m.label + m.name}>
              <strong>{m.label}</strong>
              <span>{m.name || '尚未选择'}</span>
              <Badge>{m.state}</Badge>
            </div>
          ))}
          {!models.length && <p>{state}</p>}
        </div>
      </StudioModal>
    </div>
  );
}
