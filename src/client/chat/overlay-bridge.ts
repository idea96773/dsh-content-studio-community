import { useEffect, useState } from 'react';
import type { PlanningStage } from '@/shared/strategy-assistant';
import type { WorkbenchLayout } from '../lib/context';

/**
 * 浮层开合桥（v0.3 R2 起，V2 扩展支持三阶段定位与官方右侧并排协作栏）。
 */

export interface OverlayIntent {
  /** 定位目标文章（写作台 navigate({kind:'article',id}) 的 id）。 */
  readonly articleId?: string;
  /** 定位 Studio 业务页面（例如账号策划 / 起号计划 / 内容排期）。 */
  readonly studioRoute?: PlanningStage;
  readonly accountId?: string;
  readonly proposalId?: string;
}

export interface PlanningSidebarTarget {
  readonly sessionId?: string;
  readonly accountId?: string;
  readonly proposalId?: string;
  readonly stage?: PlanningStage;
}

let overlayOpen = false;
const overlayListeners = new Set<() => void>();
let entryButtonEl: HTMLButtonElement | null = null;

let overlayIntent: OverlayIntent | undefined;
const overlayIntentListeners = new Set<() => void>();
let overlayAvailable = true;

let sidebarOpener: ((target?: PlanningSidebarTarget) => boolean) | undefined;
let sidebarTarget: PlanningSidebarTarget | undefined;
const sidebarTargetListeners = new Set<() => void>();

export const WORKBENCH_PANEL_ID = 'dsh-wewrite';
export const PLANNING_SIDEBAR_KIND = 'content-studio-planning';
export const PLANNING_SIDEBAR_ID = 'dsh-wewrite-planning';
let layout: WorkbenchLayout | undefined;

export function bindWorkbenchPanel(service: WorkbenchLayout): () => void {
  layout = service;
  const sync = () => updateOpen(service.panelInfo.getSnapshot().activePanelId === WORKBENCH_PANEL_ID);
  const unsubscribe = service.panelInfo.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    if (layout === service) {
      if (isOverlayOpen()) service.selectPanel(null);
      layout = undefined;
      updateOpen(false);
    }
  };
}

export function bindPlanningSidebar(opener: (target?: PlanningSidebarTarget) => boolean): () => void {
  sidebarOpener = opener;
  return () => {
    if (sidebarOpener === opener) sidebarOpener = undefined;
  };
}

export function hasPlanningSidebar(): boolean {
  return sidebarOpener !== undefined;
}

export function openPlanningSidebar(target?: PlanningSidebarTarget): boolean {
  sidebarTarget = target;
  sidebarTargetListeners.forEach((listener) => listener());
  if (sidebarOpener) {
    const opened = sidebarOpener(target);
    if (opened) {
      setOverlayOpen(false);
      return true;
    }
  }
  if (isOverlayAvailable()) {
    openOverlayWithStrategy(
      target?.accountId
        ? { accountId: target.accountId, ...(target.proposalId ? { proposalId: target.proposalId } : {}), ...(target.stage ? { stage: target.stage } : {}) }
        : undefined,
    );
  }
  return false;
}

export function usePlanningSidebarTarget(): PlanningSidebarTarget | undefined {
  const [target, setTarget] = useState<PlanningSidebarTarget | undefined>(sidebarTarget);
  useEffect(() => {
    const sync = () => setTarget(sidebarTarget);
    sidebarTargetListeners.add(sync);
    return () => {
      sidebarTargetListeners.delete(sync);
    };
  }, []);
  return target;
}

export function hasWorkbenchPanel(): boolean {
  return layout !== undefined;
}

/** On desktop a click on the collapsed rail also reveals the session list. */
export function toggleFromSidebar(wide: boolean): void {
  const opening = !isOverlayOpen();
  if (opening && !wide && layout && window.matchMedia('(min-width: 768px)').matches) {
    layout.toggleSidebar();
  }
  setOverlayOpen(opening);
}

export function setOverlayOpen(next: boolean): void {
  if (layout) {
    if (next !== isOverlayOpen()) layout.selectPanel(next ? WORKBENCH_PANEL_ID : null);
    return;
  }
  updateOpen(next);
}

function updateOpen(next: boolean): void {
  if (overlayOpen === next) return;
  overlayOpen = next;
  overlayListeners.forEach((listener) => listener());
}

/** 读当前开合态（入口按钮 toggle 语义：点击时读现值取反）。 */
export function isOverlayOpen(): boolean {
  return layout ? layout.panelInfo.getSnapshot().activePanelId === WORKBENCH_PANEL_ID : overlayOpen;
}

export function setOverlayEntryButtonEl(node: HTMLButtonElement | null): void {
  entryButtonEl = node;
}

export function focusOverlayEntry(): void {
  entryButtonEl?.focus();
}

export function markOverlayAvailable(available: boolean): void {
  overlayAvailable = available;
}

export function isOverlayAvailable(): boolean {
  return overlayAvailable || hasWorkbenchPanel();
}

/** 聊天卡片动作入口：开浮层 + 记录定位意图（AC-M2-04）。 */
export function openOverlayWithArticle(articleId: string): void {
  overlayIntent = { articleId };
  setOverlayOpen(true);
  overlayIntentListeners.forEach((listener) => listener());
}

/** 聊天卡片动作入口：开浮层 + 定位账号策划/起号计划/排期页。 */
export function openOverlayWithStrategy(target?: { accountId: string; proposalId?: string; stage?: PlanningStage }): void {
  const studioRoute: PlanningStage = target?.stage ?? 'strategy';
  overlayIntent = {
    studioRoute,
    ...(target?.accountId ? { accountId: target.accountId } : {}),
    ...(target?.proposalId ? { proposalId: target.proposalId } : {}),
  };
  setOverlayOpen(true);
  overlayIntentListeners.forEach((listener) => listener());
}

/** 一次性消费当前 intent（取走即清空；QA 契约：第二次调用必须返回 undefined）。 */
export function consumeOverlayIntent(): OverlayIntent | undefined {
  const intent = overlayIntent;
  overlayIntent = undefined;
  return intent;
}

export function useOverlayOpen(): boolean {
  const [open, setOpen] = useState(overlayOpen);
  useEffect(() => {
    const listener = () => setOpen(overlayOpen);
    overlayListeners.add(listener);
    return () => {
      overlayListeners.delete(listener);
    };
  }, []);
  return open;
}

export function useOverlayIntent(
  navigate: (
    route:
      | { kind: 'article'; id: string }
      | { kind: 'strategy'; accountId?: string; proposalId?: string }
      | { kind: 'launch' }
      | { kind: 'schedule' },
  ) => void,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return;
    const applyIntent = () => {
      const intent = consumeOverlayIntent();
      if (intent?.articleId) navigate({ kind: 'article', id: intent.articleId });
      else if (intent?.studioRoute === 'launch' && !intent.proposalId) navigate({ kind: 'launch' });
      else if (intent?.studioRoute === 'schedule' && !intent.proposalId) navigate({ kind: 'schedule' });
      else if (intent?.studioRoute) {
        navigate({
          kind: 'strategy',
          ...(intent.accountId ? { accountId: intent.accountId } : {}),
          ...(intent.proposalId ? { proposalId: intent.proposalId } : {}),
        });
      }
    };
    applyIntent();
    overlayIntentListeners.add(applyIntent);
    return () => {
      overlayIntentListeners.delete(applyIntent);
    };
  }, [navigate, enabled]);
}
