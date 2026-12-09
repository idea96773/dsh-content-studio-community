import { safeConsole } from '../shared/logging';
import { useEffect, useRef } from 'react';
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import { NativePlanningProvider, NativeSessionAdapter } from './chat/native-planning-chat';
import { PlanningSidebarSurface, PlanningSidebarTitle } from './chat/planning-sidebar';
import { WewriteApp } from './App';
import type { ClientContext, SidebarFooterActionProps, WewriteViewProps } from './lib/context';
import { createRpc } from './lib/rpc';
import { registerSlot } from './lib/slot-register';
import { Icon } from './components/Icon';
import { LOCALE_NAMESPACE, en, zh } from './lib/i18n';
import {
  PLANNING_SIDEBAR_ID,
  PLANNING_SIDEBAR_KIND,
  WORKBENCH_PANEL_ID,
  bindPlanningSidebar,
  bindWorkbenchPanel,
  hasWorkbenchPanel,
  focusOverlayEntry,
  toggleFromSidebar,
  markOverlayAvailable,
  setOverlayEntryButtonEl,
  setOverlayOpen,
  useOverlayOpen,
} from './chat/overlay-bridge';
import { registerChat } from './chat/register-chat';
import { registerComposer } from './composer/register-composer';

function warnDegraded(action: string, error: unknown): void {
  safeConsole.warn(`[dsh-wewrite] ${action} 失败，已降级跳过`, error);
}

export const name = 'dsh-wewrite-client';
export const inject = ['slots', 'locale', 'connection'];

export function apply(ctx: ClientContext): void {
  let disposeLocale: (() => void) | undefined;
  let fallbackT: (key: string) => string;
  try {
    disposeLocale = ctx.locale.register(LOCALE_NAMESPACE, { zh, en });
    fallbackT = ctx.locale.bind(LOCALE_NAMESPACE);
  } catch (error) {
    warnDegraded('locale.register', error);
    fallbackT = (key) => key;
  }

  const rpc = createRpc(ctx);
  try {
    ctx.inject?.(['workspaces'], (child) => {
      rpc.directoryPicker = child.workspaces;
      child.effect(() => () => { rpc.directoryPicker = undefined; }, 'wewrite.library.directory-picker');
    });
  } catch (error) { warnDegraded('library.directory-picker', error); }

  const native = new NativeSessionAdapter();
  ctx.inject?.(['sessions', 'workspaces', 'conversation', 'uiWorkspace'], child => {
    child.effect(() => native.connect(child), 'wewrite.native-planning');
  });

  function StudioSurface({ view }: { view?: WewriteViewProps }) {
    return (
      <NativePlanningProvider adapter={native} view={view}>
        <WewriteApp rpc={rpc} t={fallbackT} studio acceptArticleLinks />
      </NativePlanningProvider>
    );
  }

  function View(props: WewriteViewProps) {
    return <StudioSurface view={props} />;
  }

  function WewriteSidebarEntry({ wide }: SidebarFooterActionProps) {
    const open = useOverlayOpen();
    return (
      <div className={wide ? 'ww-sidebar-entry' : 'ww-sidebar-entry ww-sidebar-entry--rail'}>
        <button
          type="button"
          className="ww-sidebar-entry__btn"
          data-testid="ww-sidebar-entry"
          aria-label="打开 Content Studio"
          aria-expanded={open}
          ref={(node) => {
            setOverlayEntryButtonEl(node);
          }}
          onClick={() => toggleFromSidebar(wide)}
        >
          <Icon name="pen-line" size={wide ? 16 : 20} />
          {wide ? <span className="ww-sidebar-entry__label">{fallbackT('panel.label')}</span> : null}
        </button>
      </div>
    );
  }

  function closeWorkbench() {
    setOverlayOpen(false);
    focusOverlayEntry();
  }

  function DockedWorkbench() {
    const panel = useRef<HTMLElement>(null);
    useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
    return (
      <section
        ref={panel}
        tabIndex={-1}
        className="ww-overlay ww-overlay--docked"
        aria-label={fallbackT('panel.label')}
        onKeyDown={event => {
          const target = event.target;
          if (event.key !== 'Escape' || event.defaultPrevented || !(target instanceof Element)) return;
          if (!event.currentTarget.contains(target) || target.closest('[role="dialog"],[role="menu"],[role="listbox"],[aria-haspopup][aria-expanded="true"]')) return;
          event.stopPropagation();
          closeWorkbench();
        }}
      >
        <div className="ww-overlay__body"><StudioSurface /></div>
      </section>
    );
  }

  function WewriteOverlay() {
    const open = useOverlayOpen();
    if (hasWorkbenchPanel()) return null;
    return (
      <Modal open={open} onClose={closeWorkbench} title={fallbackT('panel.label')} headless className="ww-overlay">
        <div className="ww-overlay__body"><StudioSurface /></div>
      </Modal>
    );
  }

  let disposeSlot: (() => void) | undefined;
  let disposeFooter: (() => void) | undefined;
  let disposeOverlay: (() => void) | undefined;
  try {
    disposeSlot = registerSlot(ctx, 'conversation.view', () =>
      ctx.slots.register(
        {
          name: 'conversation.view',
          id: 'wewrite',
          order: 50,
          locale: 'zh',
          label: () => fallbackT('panel.label'),
          inject: (sessionId: string) => ({ sessionId }),
        },
        View,
      ),
    );
  } catch (error) {
    warnDegraded('slots.register（conversation.view）', error);
  }
  try {
    disposeFooter = registerSlot(ctx, 'sidebar.footer.action', () =>
      ctx.slots.register(
        { name: 'sidebar.footer.action', id: 'wewrite', order: 100, label: () => fallbackT('panel.label') },
        WewriteSidebarEntry,
      ),
    );
  } catch (error) {
    warnDegraded('slots.register（sidebar.footer.action）', error);
  }
  try {
    disposeOverlay = registerSlot(ctx, 'shell.overlay', () =>
      ctx.slots.register(
        { name: 'shell.overlay', id: 'wewrite', order: 100, label: () => fallbackT('panel.label') },
        WewriteOverlay,
      ),
    );
    markOverlayAvailable(true);
  } catch (error) {
    warnDegraded('slots.register（shell.overlay）', error);
    markOverlayAvailable(false);
  }

  ctx.inject?.(['layout'], subCtx => {
    const layout = subCtx.layout;
    if (!layout?.selectPanel || !layout.panelInfo) return;
    const disposeMain = registerSlot(subCtx, 'main', () => {
      const unregister = subCtx.slots.register({ name: 'main', key: WORKBENCH_PANEL_ID }, DockedWorkbench);
      const unbind = bindWorkbenchPanel(layout);
      return () => { unbind(); unregister(); };
    });
    subCtx.effect(() => disposeMain, 'wewrite-main-panel');
  });

  // 官方右侧并排协作栏（Harness 0.2.2+）：动态子 fiber 探测，旧宿主自动休眠降级
  try {
    ctx.inject?.(['sidebarRight', 'sidebarRightTabs'], (subCtx) => {
      const sidebarRight = subCtx.sidebarRight;
      const sidebarRightTabs = subCtx.sidebarRightTabs;
      if (!sidebarRight || !sidebarRightTabs) return;
      const disposeType = sidebarRightTabs.register({
        id: PLANNING_SIDEBAR_ID,
        kind: PLANNING_SIDEBAR_KIND,
        multiple: false,
        title: () => 'AI 策划协同',
        keepMounted: false,
      });
      const disposeBody = registerSlot(subCtx, 'sidebar.right.pane.tab', () =>
        subCtx.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: PLANNING_SIDEBAR_ID,
            inject: (sessionId: string) => ({ sessionId }),
          },
          (props: { readonly sessionId?: string }) => (
            <PlanningSidebarSurface rpc={rpc} adapter={native} sessionId={props.sessionId} />
          ),
        ),
      );
      const disposeTitle = registerSlot(subCtx, 'sidebar.right.pane.tab.title', () =>
        subCtx.slots.register(
          { name: 'sidebar.right.pane.tab.title', key: PLANNING_SIDEBAR_ID },
          PlanningSidebarTitle,
        ),
      );
      const unbind = bindPlanningSidebar((target) => {
        try {
          const sid = target?.sessionId ?? native.current();
          if (sid && typeof sidebarRight.openTabIn === 'function') {
            sidebarRight.openTabIn(sid, PLANNING_SIDEBAR_KIND, { revealIfOpened: true });
            return true;
          }
          if (typeof sidebarRight.openTab === 'function') {
            sidebarRight.openTab(PLANNING_SIDEBAR_KIND, { revealIfOpened: true });
            return true;
          }
          return false;
        } catch {
          return false;
        }
      });
      subCtx.effect(() => () => {
        unbind();
        disposeTitle?.();
        disposeBody?.();
        disposeType?.();
      }, 'wewrite-planning-sidebar');
    });
  } catch (error) {
    warnDegraded('sidebarRight planning pane', error);
  }

  try {
    registerChat(ctx, rpc);
  } catch (error) {
    warnDegraded('registerChat', error);
  }
  try {
    registerComposer(ctx, rpc);
  } catch (error) {
    warnDegraded('registerComposer', error);
  }

  ctx.effect(
    () => () => {
      disposeSlot?.();
      disposeFooter?.();
      disposeOverlay?.();
      disposeLocale?.();
      setOverlayOpen(false);
    },
    'wewrite-client',
  );
}
