import {voiceNames} from '@/shared/edition';
import type { AppliedLayout, writableLayout } from '@/shared/article-layout';
import type { z } from 'zod';
type WritableLayout = z.infer<typeof writableLayout>;
import type { DeliveryList, DeliveryView, PendingLayoutOutput } from '@/shared/delivery';
import type {
  V3CoverFraming,
  V3CoverType,
  V3SlotId,
  V3SlotMode,
  V3VisualPackageResult,
  V3VisualView,
} from '@/shared/v3-visuals';
import type { V3DistPlatform, V3DistributionView } from '@/shared/v3-distribution';
import type { LibraryRights } from '@/shared/library';
import type { V3MaterialInput } from '@/shared/v3-materials';
import type { V3Selection, V3Session, V3VoiceMode } from '@/shared/v3-workflow';
import type { WewriteRpc } from '../../lib/rpc';

export type V3EntryMode = 'materials' | 'title' | 'manuscript';
export type { V3VoiceMode } from '@/shared/v3-workflow';
export type V3PersonaChoice = 'default' | V3VoiceMode;

export interface V3CoverageItem {
  order: number;
  id: string;
  version: number;
  label: string;
  from: number;
  to: number;
  totalChars: number;
  contentHash: string;
}

export interface V3SessionBrief {
  topic: string;
  targetCharacters: number;
  sourceDigest: string;
  writingMethod: string;
}

export interface V3SessionView extends V3Session {
  draftRevision?:number;
  resumeDraft?:import('@/shared/v3-workflow').V3DraftFields;
  draftCoverage?:V3CoverageItem[];
  coverage: V3CoverageItem[];
  totalChars: number;
  brief: V3SessionBrief;
}

export interface V3PersonaConfig {
  methods?: import('@/shared/method-pack').MethodSummary;
  revision: number;
  persona: V3VoiceMode;
}

export interface DraftMaterialItem {
  uid: string;
  kind: V3MaterialInput['kind'];
  id: string;
  version: number;
  label: string;
  text?: string;
  totalChars?: number;
  rights?: LibraryRights;
  rangeEnabled: boolean;
  rangeFrom: string;
  rangeTo: string;
}

export function defaultInlineRights(): LibraryRights {
  return {
    local: true,
    deepseek: false,
    openai: false,
    quote: true,
    visual: true,
  };
}

export function toV3MaterialInputs(items: readonly DraftMaterialItem[]): V3MaterialInput[] {
  return items.map((item) => {
    const range = item.rangeEnabled ? parseUtf16Range(item.label, item.rangeFrom, item.rangeTo) : undefined;
    if (item.kind === 'library') {
      return {
        kind: 'library',
        id: item.id,
        version: item.version,
        ...(range ? { range } : {}),
      };
    }
    if (item.kind === 'topic') {
      return {
        kind: 'topic',
        id: item.id,
        revision: item.version,
      };
    }
    return {
      kind: item.kind,
      id: item.id,
      version: item.version,
      label: item.label.trim() || '未命名素材',
      text: item.text ?? '',
      rights: item.rights ?? defaultInlineRights(),
      ...(range ? { range } : {}),
    };
  });
}

export function parseUtf16Range(label: string, rawFrom: string, rawTo: string): { from: number; to: number } {
  const from = Number.parseInt(rawFrom.trim(), 10);
  const to = Number.parseInt(rawTo.trim(), 10);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from) {
    throw new Error(`《${label}》选段区间无效：需满足 0 ≤ 起始 < 结束（UTF-16 字符偏移）。`);
  }
  return { from, to };
}

export function fromSessionMaterials(
  materials: readonly V3MaterialInput[],
  coverage: readonly V3CoverageItem[],
): DraftMaterialItem[] {
  return materials.map((item, index) => {
    const cov = coverage[index];
    const range = 'range' in item ? item.range : undefined;
    const version = item.kind === 'topic' ? item.revision : item.version;
    return {
      uid: `${item.kind}:${item.id}:${index}`,
      kind: item.kind,
      id: item.id,
      version,
      label: 'label' in item ? item.label : (cov?.label ?? `资料 ${item.id.slice(0, 8)}`),
      text: 'text' in item ? item.text : undefined,
      totalChars: cov?.totalChars ?? ('text' in item ? item.text.length : undefined),
      rights: 'rights' in item ? { ...item.rights } : undefined,
      rangeEnabled: Boolean(range),
      rangeFrom: range ? String(range.from) : '0',
      rangeTo: range ? String(range.to) : String(cov?.totalChars ?? ('text' in item ? item.text.length : '')),
    };
  });
}

const SESSION_KEY_PREFIX = 'dsh-studio.v3.session:';

export function readStoredSessionId(accountId: string): string | null {
  try {
    return window.sessionStorage.getItem(SESSION_KEY_PREFIX + accountId);
  } catch {
    return null;
  }
}

export function writeStoredSessionId(accountId: string, sessionId: string | null): void {
  try {
    if (sessionId) window.sessionStorage.setItem(SESSION_KEY_PREFIX + accountId, sessionId);
    else window.sessionStorage.removeItem(SESSION_KEY_PREFIX + accountId);
  } catch {
    /* sessionStorage is optional */
  }
}

export function v3Prepare(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    sessionId: string;
    revision: number;
    topic: string;
    materials: V3MaterialInput[];
  },
  signal?: AbortSignal,
): Promise<V3SessionView> {
  return rpc.call<V3SessionView>('v3/prepare', payload, signal);
}

export function v3Read(
  rpc: WewriteRpc,
  payload: { account_id: string; sessionId: string },
  signal?: AbortSignal,
): Promise<V3SessionView> {
  return rpc.call<V3SessionView>('v3/read', payload, signal);
}

export function v3RestrictMaterial(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    sessionId: string;
    revision: number;
    materialId: string;
    rights: LibraryRights;
  },
  signal?: AbortSignal,
): Promise<{ sessionId: string; revision: number; restricted: boolean }> {
  return rpc.call('v3/restrictMaterial', payload, signal);
}

export function v3GenerateTitles(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    sessionId: string;
    revision: number;
    requestId: string;
  },
  signal?: AbortSignal,
): Promise<V3SessionView> {
  return rpc.call<V3SessionView>('v3/titles', payload, signal);
}

export function v3WriteBody(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    sessionId: string;
    revision: number;
    requestId: string;
    selection: V3Selection;
    persona: V3PersonaChoice;
  },
  signal?: AbortSignal,
): Promise<V3SessionView> {
  return rpc.call<V3SessionView>('v3/write', payload, signal);
}

export function v3PersonaRead(
  rpc: WewriteRpc,
  accountId: string,
  signal?: AbortSignal,
): Promise<V3PersonaConfig> {
  return rpc.call<V3PersonaConfig>('v3/persona/read', { account_id: accountId }, signal);
}

export function v3PersonaSave(
  rpc: WewriteRpc,
  payload: { account_id: string; revision: number; persona: V3VoiceMode },
  signal?: AbortSignal,
): Promise<V3PersonaConfig> {
  return rpc.call<V3PersonaConfig>('v3/persona/save', payload, signal);
}

export function v3DeliveryList(
  rpc: WewriteRpc,
  accountId: string,
  signal?: AbortSignal,
): Promise<DeliveryList> {
  return rpc.call<DeliveryList>('delivery/list', { account_id: accountId }, signal);
}

export function v3DeliveryRead(
  rpc: WewriteRpc,
  accountId: string,
  articleId: string,
  signal?: AbortSignal,
): Promise<DeliveryView> {
  return rpc.call<DeliveryView>('delivery/read', { account_id: accountId, articleId }, signal);
}

export function v3ApplyPendingLayout(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    sourceVersion: string;
    expectedLayoutRevision: number;
    options: WritableLayout;
  },
  signal?: AbortSignal,
): Promise<AppliedLayout> {
  return rpc.call<AppliedLayout>(
    'delivery/applyLayout',
    { ...payload, mode: 'pending-external-review' as const },
    signal,
  );
}

export function v3PendingOutput(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    sourceVersion: string;
    expectedLayoutRevision: number;
    format: 'preview' | 'html' | 'clipboard';
  },
  signal?: AbortSignal,
): Promise<PendingLayoutOutput> {
  return rpc.call<PendingLayoutOutput>('delivery/pendingOutput', payload, signal);
}

export function v3VisualsRead(
  rpc: WewriteRpc,
  accountId: string,
  articleId: string,
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/read', { account_id: accountId, articleId }, signal);
}

export function v3VisualsPlan(
  rpc: WewriteRpc,
  payload: { account_id: string; articleId: string; revision: number },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/plan', payload, signal);
}

export function v3VisualsPlaceSlot(
  rpc: WewriteRpc,
  payload: { account_id: string; articleId: string; revision: number; slotId: V3SlotId; paragraphIndex: number },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/placeSlot', payload, signal);
}

export function v3VisualsExportPackage(
  rpc: WewriteRpc,
  payload: { account_id: string; articleId: string },
  signal?: AbortSignal,
): Promise<V3VisualPackageResult> {
  return rpc.call<V3VisualPackageResult>('v3/visuals/exportPackage', payload, signal);
}

export function v3VisualsUpdateSlot(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    slotId: V3SlotId;
    title?: string;
    caption?: string;
    insertAfter?: string;
    insertAfterIndex?: number;
    prompt?: string;
    mode?: V3SlotMode;
    sourceHint?: string;
    status?: 'pending' | 'skipped';
  },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/updateSlot', payload, signal);
}

export function v3VisualsGenerateSlot(
  rpc: WewriteRpc,
  payload: { account_id: string; articleId: string; revision: number; slotId: V3SlotId; prompt?: string },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/generateSlot', payload, signal);
}

export function v3VisualsUploadSlot(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    slotId: V3SlotId;
    base64: string;
    mime: string;
    reference?: {url:string; useAuthorized:true};
    insertIntoMarkdown?: boolean;
  },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/uploadSlot', payload, signal);
}

export function v3VisualsRemoveSlotImage(
  rpc: WewriteRpc,
  payload: { account_id: string; articleId: string; revision: number; slotId: V3SlotId; removeFromMarkdown?: boolean },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/removeSlotImage', payload, signal);
}

export function v3VisualsPlanCover(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    coverFraming?: V3CoverFraming;
    userInstruction?: string;
  },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/planCover', payload, signal);
}

export function v3VisualsGenerateCover(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    variant: 'wide' | 'square' | 'both';
    prompt?: string;
    coverFraming?: V3CoverFraming;
    coverHeadline?: string;
    coverSubline?: string;
    coverLabel?: string;
    coverType?: V3CoverType;
  },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/generateCover', payload, signal);
}

export function v3VisualsUploadCover(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    variant: 'wide' | 'square';
    base64: string;
    mime: string;
  },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/uploadCover', payload, signal);
}

export function v3VisualsUpdateCoverCrop(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    shareMode?: 'sync-crop' | 'independent';
    cropX?: number;
    cropY?: number;
    widePrompt?: string;
    squarePrompt?: string;
    coverFraming?: V3CoverFraming;
    coverHeadline?: string;
    coverSubline?: string;
    coverLabel?: string;
    coverType?: V3CoverType;
    visualSubject?: string;
  },
  signal?: AbortSignal,
): Promise<V3VisualView> {
  return rpc.call<V3VisualView>('v3/visuals/updateCoverCrop', payload, signal);
}

export function v3DistributionRead(
  rpc: WewriteRpc,
  accountId: string,
  articleId: string,
  signal?: AbortSignal,
): Promise<V3DistributionView> {
  return rpc.call<V3DistributionView>('v3/distribution/read', { account_id: accountId, articleId }, signal);
}

export function v3DistributionAdapt(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    platform: V3DistPlatform;
    extraInstruction?: string;
  },
  signal?: AbortSignal,
): Promise<V3DistributionView> {
  return rpc.call<V3DistributionView>('v3/distribution/adapt', payload, signal);
}

export function v3DistributionSave(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    platform: V3DistPlatform;
    title: string;
    body: string;
    tags: string[];
    coverHook: string;
    originalLink: string;
  },
  signal?: AbortSignal,
): Promise<V3DistributionView> {
  return rpc.call<V3DistributionView>('v3/distribution/save', payload, signal);
}

export function v3DistributionMarkExported(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    platform: V3DistPlatform;
  },
  signal?: AbortSignal,
): Promise<V3DistributionView> {
  return rpc.call<V3DistributionView>('v3/distribution/markExported', payload, signal);
}

export function v3DistributionClear(
  rpc: WewriteRpc,
  payload: {
    account_id: string;
    articleId: string;
    revision: number;
    platform: V3DistPlatform;
  },
  signal?: AbortSignal,
): Promise<V3DistributionView> {
  return rpc.call<V3DistributionView>('v3/distribution/clear', payload, signal);
}

export function personaLabel(voice: V3VoiceMode, names = voiceNames): string {
  if (voice === 'laogu-patient') return names[1] ?? '人设未导入';
  return voice === 'shen-neutral' ? (names[0] ?? '人设未导入') : '无默认人设';
}
