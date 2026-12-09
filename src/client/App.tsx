import { useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Translate } from './lib/context';
import type { WewriteRpc } from './lib/rpc';
import type { Route } from './lib/router';
import { AccountBoundary, useAccountContext } from './studio/account-context';
import { StrategyPage } from './studio/StrategyPage';
import { LaunchPlanPage } from './studio/LaunchPlanPage';
import { TitleLabPage } from './studio/TitleLabPage';
import { LibraryPage } from './studio/LibraryPage';
import { PeerResearchPage } from './studio/PeerResearchPage';
import { WritingBriefPage } from './studio/WritingBriefPage';
import { DeliveryPage } from './studio/DeliveryPage';
import { AnalyticsPage } from './studio/AnalyticsPage';
import { VisualStudioPage } from './studio/VisualStudioPage';
import { V3CreationWorkspace } from './studio/v3/V3CreationWorkspace';
import { V3PendingDeliveryPanel } from './studio/v3/V3PendingDeliveryPanel';
import { V3VisualsWorkspace } from './studio/v3/V3VisualsWorkspace';
import { V3DistributionWorkspace } from './studio/v3/V3DistributionWorkspace';
import { ImportManuscript } from './studio/ImportManuscript';
import { SkillManager } from './studio/SkillManager';
import { TopicCenterPage } from './studio/TopicCenterPage';
import { EditorialCalendar } from './studio/EditorialCalendar';
import { AccountManagement } from './studio/AccountManagement';
import './studio/accounts.css';
import './studio/production-v11.css';
import { StudioLayout } from './studio/StudioLayout';
import { StudioDashboard } from './studio/StudioDashboard';
import { AllArticlesPage } from './studio/AllArticlesPage';
import { StartupCard } from './components/StartupCard';
import { TopBar } from './components/TopBar';
import { PipelineStepper } from './components/PipelineStepper';
import { Icon } from './components/Icon';
import { ProgressCard } from './components/ProgressCard';
import { ToastHost } from './components/Toast';
import { useStore, WewriteProvider } from './store';
import { useOverlayIntent } from './chat/overlay-bridge';
import { WorkbenchPanel } from './panels/workbench-panel';
import { CreationModeContext } from './panels/creation-mode';
import { SchedulePanel } from './panels/schedule-panel';
import { AccountModelSettings } from './studio/AccountModelSettings';
import { SettingsPanel } from './panels/settings-panel';
import './styles/tokens.css';
import './styles/base.css';
import './styles/topbar.css';
import './styles/rail.css';
import './styles/workbench.css';
import './styles/overlay.css';
import './styles/states.css';
import './styles/panels.css';
import './styles/settings.css';
import './styles/editor.css';
import './styles/preview.css';
import './styles/generation.css';

/**
 * 面板根组件：挂载根元素带 class="dsh-wewrite-panel"（--ww-* token 作用域）。
 * v0.2 工作区范式（uiux-workbench-delta §1-0）：
 * TopBar（4 导航对象）+ 内容区（工作区路由满铺 .ww-content--flush）
 * + 右下 ProgressCard + 首次提交全屏确认 GenerationLayer + Toast 栈。
 */

const NARROW_BREAKPOINT = 900;
const POLL_IDLE_MS = 10000;
const POLL_ACTIVE_MS = 3000;

function usePanelWidth(): { ref: RefObject<HTMLDivElement>; width: number; contentWidth: number } {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1280);
  const [contentWidth, setContentWidth] = useState(1280);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const measure = entry.target === element ? setWidth : setContentWidth;
        measure(Math.round(entry.contentRect.width));
      }
    });
    observer.observe(element);
    const content = element.querySelector('.ww-content');
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return { ref, width, contentWidth };
}

function GenerationLayer() {
  const store = useStore();
  const { generation, activeRun, retryGeneration, cancelGeneration, setGenerationOverlay, refreshSnapshot, toast, t } = store;
  const announced = useRef<string | null>(null);

  useEffect(() => {
    if (!activeRun || !generation) return;
    if (activeRun.status === 'succeeded' && announced.current !== activeRun.id) {
      announced.current = activeRun.id;
      toast.push({ kind: 'success', title: t('toast.generateDone'), detail: `《${generation.topic}》已生成，去写作台查看。` });
      void refreshSnapshot();
    }
  }, [activeRun, generation, refreshSnapshot, toast, t]);

  if (!generation || !generation.overlayOpen) return null;
  const terminal = activeRun !== undefined && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(activeRun.status);

  return (
    <Modal
      open
      className="ww-workbench-dialog"
      onClose={() => setGenerationOverlay(false)}
      title={`正在生成《${generation.topic}》`}
      closeLabel="关闭生成视图"
      contentClassName="ww-generation-modal"
      footer={activeRun ? <>
        <Button variant="ghost" size="sm" onClick={() => setGenerationOverlay(false)}>转入后台</Button>
        <Button variant="ghost" size="sm" icon={<Icon name="x" size={16} />} onClick={() => void cancelGeneration()}>取消生成</Button>
        {terminal && <Button variant="primary" size="sm" className="ww-btn-accent" onClick={() => setGenerationOverlay(false)}>收起</Button>}
      </> : undefined}
    >
      <div aria-live="polite">
        {activeRun ? (
          <PipelineStepper
            run={activeRun}
            topic={generation.topic}
            onRetry={() => void retryGeneration()}
            retrying={false}
          />
        ) : (
          <p className="ww-generation-modal__pending">已提交，等待宿主调度…</p>
        )}
      </div>
    </Modal>
  );
}

function PanelBody() {
  const store = useStore();
  const { route } = store;
  const accounts=useAccountContext();
  if(accounts && route.kind === 'settings') {
    return <AccountModelSettings key={route.section ?? 'llm'} initialSection={route.section} />;
  }
  switch (route.kind) {
    case 'skills': return <SkillManager/>;
    case 'writing-brief': return <WritingBriefPage initialTopicId={route.topicId}/>;
    case 'review':
      return <DeliveryPage key="review" articleId={route.articleId} initialTab="review"/>;
    case 'feedback':
      return <AnalyticsPage key="feedback" articleId={route.articleId} />;
    case 'delivery':
      return accounts
        ? <V3DistributionWorkspace articleId={route.articleId} />
        : <DeliveryPage key="delivery" articleId={route.articleId} initialTab="drafts"/>;
    case 'visual':
      return accounts
        ? <V3VisualsWorkspace articleId={route.articleId} />
        : <VisualStudioPage key="visual" articleId={route.articleId} initialTab={route.articleId ? 'layout' : 'cards'}/>;
    case 'layout':
      return accounts ? <V3PendingDeliveryPanel articleId={route.articleId} /> : <VisualStudioPage key="layout" articleId={route.articleId} initialTab="layout" />;
    case 'strategy':
      return <StrategyPage />;
    case 'launch':
      return <LaunchPlanPage />;
    case 'titles':
      return <TitleLabPage />;
    case 'library':
      return <LibraryPage />;
    case 'peer-research':
      return <PeerResearchPage />;
    case 'accounts': return <AccountManagement/>;
    case 'dashboard': return <StudioDashboard />;
    case 'compose':
      return accounts ? <V3CreationWorkspace initialEntry={route.entry} initialSessionId={route.sessionId} fresh={route.fresh} /> : <StartupCard />;
    case 'home':
    case 'articles':
      return accounts ? <AllArticlesPage /> : <WorkbenchPanel />;
    case 'article':
      return <WorkbenchPanel articleId={route.id} />;
    case 'hotspots':
      return accounts ? <TopicCenterPage /> : <StartupCard />;
    case 'topic-center':
      return accounts ? <TopicCenterPage initialTab={route.tab} /> : <StartupCard />;
    case 'schedule':
      return accounts?.directory.current ? <EditorialCalendar /> : <SchedulePanel />;
    case 'settings':
      return <SettingsPanel key={route.section} initialGroup={route.section === 'llm' || route.section === 'images' || route.section === 'wechat' ? route.section : undefined} />;
  }
}

interface AppProps { studio?: boolean; rpc: WewriteRpc; t: Translate; acceptArticleLinks?: boolean; initialRoute?:Route }
export function WewriteApp(props:AppProps) {
  if(!props.studio)return <WorkbenchSurface {...props}/>;
  return <AccountBoundary rpc={props.rpc}>{(client,id,route)=><WorkbenchSurface {...props} key={id??'workspace'} rpc={client} initialRoute={route}/>}</AccountBoundary>;
}
function WorkbenchSurface({ rpc, t, acceptArticleLinks = true, studio = false,initialRoute }:AppProps) {
  const { ref, width, contentWidth } = usePanelWidth();
  const narrow = (studio ? contentWidth : width) < NARROW_BREAKPOINT;

  return (
    <div ref={ref} className="dsh-wewrite-panel ww-root">
      <WewriteProvider rpc={rpc} t={t} narrow={narrow} studio={studio} initialRoute={initialRoute}>
        <PanelChrome compact={width < 650} panelWidth={width} studio={studio} acceptArticleLinks={acceptArticleLinks} />
      </WewriteProvider>
    </div>
  );
}

function PanelChrome({ acceptArticleLinks, studio, compact, panelWidth }: { compact: boolean; panelWidth?: number; acceptArticleLinks: boolean; studio: boolean }) {
  const store = useStore();
  const { route, navigate, snapshot, refreshSnapshot, toastMessages, dismissToast, generation, activeRun } = store;
  const accounts=useAccountContext();
  const remember=accounts?.remember;
  useEffect(()=>{remember?.(route);},[route,remember]);
  const [progressCardOpen, setProgressCardOpen] = useState(true);
  const [focusMode, setFocusMode] = useState(() => {
    try {
      return window.sessionStorage.getItem('dsh-studio.focus-mode') === 'yes';
    } catch {
      return false;
    }
  });

  // 聊天卡点击 → 写作台定位（AC-M2-04）：消费一次性 overlayIntent，路由到该文章。
  useOverlayIntent(navigate, acceptArticleLinks);

  useEffect(() => {
    void refreshSnapshot();
  }, [refreshSnapshot]);

  const generating = generation !== null && activeRun !== undefined && (activeRun.status === 'queued' || activeRun.status === 'running');

  // 新 run 提交后进度卡回到展开默认（首次全屏确认收起后由卡接管）。
  const runId = generation?.runId;
  useEffect(() => {
    if (runId) setProgressCardOpen(true);
  }, [runId]);

  useEffect(() => {
    const period = generating ? POLL_ACTIVE_MS : POLL_IDLE_MS;
    const timer = window.setInterval(() => void refreshSnapshot(), period);
    return () => window.clearInterval(timer);
  }, [generating, refreshSnapshot]);

  const connection = useMemo(() => {
    if (snapshot.status !== 'ready') return { configured: false, loading: snapshot.status === 'loading' };
    const { settings, credentials } = snapshot.data.config;
    const secretConfigured = credentials['WEWRITE_WECHAT_SECRET']?.configured ?? false;
    return { configured: secretConfigured && settings.wechatAppId.length > 0, loading: false };
  }, [snapshot]);

  const workbenchRoute = route.kind === 'home' || route.kind === 'article' || route.kind === 'articles';
  const activeFocus = studio && workbenchRoute && focusMode;

  useEffect(() => {
    if (!workbenchRoute && focusMode) {
      setFocusMode(false);
    }
  }, [workbenchRoute, focusMode]);

  useEffect(() => {
    try {
      window.sessionStorage.setItem('dsh-studio.focus-mode', focusMode ? 'yes' : 'no');
    } catch {
      /* sessionStorage is optional */
    }
  }, [focusMode]);

  const creationMode = useMemo(
    () => ({
      studio,
      focusMode: activeFocus,
      setFocusMode,
      toggleFocusMode: () => setFocusMode((value) => !value),
    }),
    [studio, activeFocus],
  );

  const scopedProduction=studio && !!accounts?.directory.current &&
    ['article','compose','writing-brief','review','visual','layout','delivery'].includes(route.kind);
  const articleId=route.kind==='article'?route.id:'articleId' in route?route.articleId:
    route.kind==='home' && snapshot.status==='ready' ? [...snapshot.data.articles].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0]?.id : undefined;
  const activeLlm = snapshot.status === 'ready' ? snapshot.data.config.settings.llmDefault : undefined;
  const llmReady = Boolean(activeLlm?.provider && activeLlm?.model);
  const articleCount = snapshot.status === 'ready' ? snapshot.data.articles.length : 0;
  const compactProdHeader = (workbenchRoute && articleCount > 0) || route.kind === 'compose' || route.kind === 'visual' || route.kind === 'delivery';
  const content = (
    <CreationModeContext.Provider value={creationMode}>
      {scopedProduction && !activeFocus && (
        <header
          data-editor-active={workbenchRoute || undefined}
          className={compactProdHeader ? 'cs-prod-header cs-prod-header--compact' : 'cs-prod-header'}
          aria-label="文章生产导航与状态"
        >
          {(!compactProdHeader && workbenchRoute) ? (
            <div className="cs-prod-head-top">
              <div className="cs-prod-head-title">
                <h1>文章创作</h1>
                <p>支持从素材起稿、已有标题直接写作，或已有母稿直接编辑精修与待审稿排版交付。</p>
              </div>
              <div className="cs-prod-head-meta">
                {llmReady ? (
                  <span className="cs-prod-pill cs-prod-pill--ok">
                    <Icon name="cpu" size={12} />
                    <span>默认模型：{activeLlm?.provider} / {activeLlm?.model}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="cs-prod-pill cs-prod-pill--warn"
                    onClick={() => navigate({ kind: 'settings', section: 'llm' })}
                  >
                    <Icon name="triangle-alert" size={12} />
                    <span>文本模型未配置 · 点击设置</span>
                  </button>
                )}
              </div>
            </div>
          ) : null}
          <div className="cs-prod-head-nav">
            <nav aria-label="文章生产工作页" className="cs-prod-tabs">
              <button type="button" data-testid="v3-tab-compose" aria-current={route.kind === 'compose' ? 'page' : undefined} onClick={()=>navigate({kind:'compose'})}>
                <Icon name="plus" size={16} />
                <span>新稿创作</span>
              </button>
              <button type="button" data-testid="v3-tab-editor" aria-current={workbenchRoute ? 'page' : undefined} onClick={()=>navigate(articleId?{kind:'article',id:articleId}:{kind:'home'})}>
                <Icon name="file-pen" size={16} />
                <span>文章编辑与精修</span>
              </button>
              <button type="button" data-testid="v3-tab-visual" aria-current={route.kind==='visual'?'page':undefined} onClick={()=>navigate({kind:'visual',articleId})}>
                <Icon name="image" size={16} />
                <span>智能配图与封面</span>
              </button>
              <button type="button" data-testid="v3-tab-layout" aria-current={route.kind==='layout'?'page':undefined} onClick={()=>navigate({kind:'layout',articleId})}>
                <Icon name="layout-template" size={16} />
                <span>待审稿排版与交付</span>
              </button>
              <button type="button" data-testid="v3-tab-delivery" aria-current={route.kind==='delivery'?'page':undefined} onClick={()=>navigate({kind:'delivery',articleId})}>
                <Icon name="send" size={16} />
                <span>多渠道分发</span>
              </button>
            </nav>
            <div className="cs-prod-actions">
              {compactProdHeader && !llmReady ? (
                <button
                  type="button"
                  className="cs-prod-pill cs-prod-pill--warn"
                  onClick={() => navigate({ kind: 'settings', section: 'llm' })}
                >
                  <Icon name="triangle-alert" size={12} />
                  <span>模型未配置</span>
                </button>
              ) : null}
              <button
                type="button"
                className="cs-ed-quick-btn"
                data-testid="cs-goto-library-import"
                title="含本地相对路径图片的 Markdown 请通过资料库导入整个目录后打开编辑副本"
                onClick={() => navigate({ kind: 'library' })}
              >
                <Icon name="folder" size={16} />
                <span>资料库带图导入</span>
              </button>
              <ImportManuscript />
            </div>
          </div>
        </header>
      )}
      <main className={workbenchRoute ? 'ww-content ww-content--flush' : 'ww-content'} id="wewrite-panel-content">
        <PanelBody />
      </main>
    </CreationModeContext.Provider>
  );
  return (
    <div className="ww-shell">
      {studio ? (
        <StudioLayout
          compact={compact}
          panelWidth={panelWidth}
          generating={generating}
          focusMode={activeFocus}
          production={scopedProduction}
          onProgress={() => setProgressCardOpen(true)}
        >
          {content}
        </StudioLayout>
      ) : (<>
      <TopBar
        route={route}
        t={store.t}
        connection={connection}
        generating={generating}
        progressCardOpen={progressCardOpen}
        onToggleProgressCard={() => setProgressCardOpen((open) => !open)}
        onNavigate={navigate}
      />
      {content}
      </>)}
      <ProgressCard open={progressCardOpen && !generation?.overlayOpen} onCollapse={() => setProgressCardOpen(false)} />
      <GenerationLayer />
      <ToastHost messages={toastMessages} onDismiss={dismissToast} />
      <span className="ww-sr-only" aria-live="polite">
        {generating ? '生成任务运行中' : ''}
      </span>
      <span className="ww-sr-only">{toastMessages.length > 0 ? toastMessages[toastMessages.length - 1].title : ''}</span>
    </div>
  );
}
