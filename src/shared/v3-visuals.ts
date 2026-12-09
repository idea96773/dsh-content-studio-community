import { z } from 'zod';
import { AccountId } from './accounts';
import type { V3ArticleParagraph, V3SlotPlacementInfo } from './visual-paragraphs';

const idStr = z.string().trim().min(1).max(160);
const shortText = z.string().trim().max(300);
const longText = z.string().trim().max(3000);
const coverPromptText = z.string().trim().max(6000);
const revision = z.number().int().nonnegative();
const percent = z.number().min(0).max(100);

export const v3SlotId = z.enum(['slot_1', 'slot_2', 'slot_3']);
export type V3SlotId = z.infer<typeof v3SlotId>;

export const v3SlotMode = z.enum(['ai-infographic', 'real-reference']);
export type V3SlotMode = z.infer<typeof v3SlotMode>;

export const v3SlotStatus = z.enum(['pending', 'ready', 'skipped']);
export type V3SlotStatus = z.infer<typeof v3SlotStatus>;

export const v3CoverType = z.enum(['myth', 'study', 'mechanism', 'decision']);
export type V3CoverType = z.infer<typeof v3CoverType>;

export const v3CoverFraming = z.enum(['wide', 'compat-square']);
export type V3CoverFraming = z.infer<typeof v3CoverFraming>;

export const v3CoverRenderedSnapshot = z.strictObject({
  headline: shortText,
  subline: shortText,
  label: shortText.optional(),
  coverType: v3CoverType,
  framing: v3CoverFraming,
  renderedAt: z.string(),
});
export type V3CoverRenderedSnapshot = z.infer<typeof v3CoverRenderedSnapshot>;

export const v3SlotPlacementState = z.enum(['anchored', 'needs-confirmation']);
export type V3SlotPlacementState = z.infer<typeof v3SlotPlacementState>;

export const v3ImageSlot = z.strictObject({
  slotId: v3SlotId,
  order: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  title: z.string().trim().min(1).max(200),
  insertAfter: shortText,
  insertAfterIndex: z.number().int().min(1).max(500).optional(),
  placementState: v3SlotPlacementState.optional(),
  purpose: shortText,
  scene: longText,
  caption: shortText,
  mode: v3SlotMode,
  prompt: longText,
  sourceHint: longText,
  status: v3SlotStatus,
  imageId: idStr.optional(),
  reference: z.strictObject({ url: z.httpUrl().max(2048), useAuthorized: z.literal(true) }).optional(),
  insertedInMarkdown: z.boolean().default(false),
});
export type V3ImageSlot = z.infer<typeof v3ImageSlot>;

export const v3DualCover = z.strictObject({
  widePrompt: coverPromptText,
  squarePrompt: longText,
  coverFraming: v3CoverFraming.optional(),
  coverHeadline: shortText.optional(),
  coverSubline: shortText.optional(),
  coverLabel: shortText.optional(),
  coverType: v3CoverType.optional(),
  articlePromise: shortText.optional(),
  wideLayoutPattern: shortText.optional(),
  visualConcept: shortText.optional(),
  visualSubject: shortText.optional(),
  composition: longText.optional(),
  colorMaterial: shortText.optional(),
  cropKeep: shortText.optional(),
  factualConstraints: longText.optional(),
  coverPlanVersion: shortText.optional(),
  coverPlanHash: shortText.optional(),
  coverPlannedAt: z.string().optional(),
  renderedSnapshot: v3CoverRenderedSnapshot.optional(),
  wideOriginalImageId: idStr.optional(),
  wideWechatImageId: idStr.optional(),
  wideImageId: idStr.optional(),
  shareImageId: idStr.optional(),
  independentImageId: idStr.optional(),
  cropFromId: idStr.optional(),
  shareMode: z.enum(['sync-crop', 'independent']).default('sync-crop'),
  cropX: percent.default(50),
  cropY: percent.default(50),
});
export type V3DualCover = z.infer<typeof v3DualCover>;

export const v3CoverPlanLlmOutput = z.strictObject({
  coverType: v3CoverType,
  articlePromise: shortText,
  coverHeadline: z.string().trim().min(1).max(80),
  coverSubline: shortText,
  coverLabel: shortText,
  wideLayoutPattern: shortText,
  visualConcept: shortText,
  visualSubject: shortText,
  composition: longText,
  colorMaterial: shortText,
  cropKeep: shortText,
  factualConstraints: longText,
});
export type V3CoverPlanLlmOutput = z.infer<typeof v3CoverPlanLlmOutput>;

export const v3VisualPlan = z.strictObject({
  account_id: AccountId,
  articleId: idStr,
  revision,
  articleUpdatedAt: z.string(),
  markdownHash: z.string().length(64).optional(),
  styleLabel: z.string().trim().min(1).max(120),
  slots: z.array(v3ImageSlot).length(3),
  extraSuggestions: z.array(z.string().trim().min(1).max(400)).max(6),
  covers: v3DualCover,
  methodVersion: shortText.optional(),
  methodHash: shortText.optional(),
  updatedAt: z.iso.datetime(),
});
export type V3VisualPlan = z.infer<typeof v3VisualPlan>;

export const v3ImagePlanLlmSlot = z.strictObject({
  order: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  title: z.string().trim().min(1).max(200),
  insertAfter: shortText,
  purpose: shortText,
  scene: longText,
  caption: shortText,
  mode: v3SlotMode,
  prompt: longText,
  sourceHint: longText,
});

export const v3ImagePlanLlmOutput = z.strictObject({
  styleLabel: z.string().trim().min(1).max(120),
  slots: z.array(v3ImagePlanLlmSlot).length(3),
  extraSuggestions: z.array(z.string().trim().min(1).max(400)).max(6),
  wideCoverPrompt: longText,
  squareCoverPrompt: longText,
});
export type V3ImagePlanLlmOutput = z.infer<typeof v3ImagePlanLlmOutput>;

const scopeArticle = z.strictObject({
  account_id: AccountId,
  articleId: idStr,
});

const scopedRevision = scopeArticle.extend({ revision });

const uploadPayload = z.strictObject({
  base64: z.string().min(1).max(14_000_000),
  mime: z.string().regex(/^image\/(png|jpeg|jpg|webp)$/i),
});

export const v3VisualCommands = {
  'v3/visuals/read': scopeArticle,
  'v3/visuals/plan': scopedRevision,
  'v3/visuals/planCover': scopedRevision.extend({
    coverFraming: v3CoverFraming.optional(),
    userInstruction: shortText.optional(),
  }),
  'v3/visuals/checkSource': scopedRevision.extend({ slotId: v3SlotId, url: z.httpUrl().max(2048) }),
  'v3/visuals/findPapers': scopedRevision.extend({ slotId: v3SlotId, query: z.string().trim().min(2).max(160) }),
  'v3/visuals/refreshPositions': scopedRevision,
  'v3/visuals/placeSlot': scopedRevision.extend({
    slotId: v3SlotId,
    paragraphIndex: z.number().int().min(1).max(500),
  }),
  'v3/visuals/exportPackage': scopeArticle,
  'v3/visuals/downloadAsset': scopeArticle.extend({imageId:idStr, variant:z.enum(['original','wechat'])}),
  'v3/visuals/updateSlot': scopedRevision.extend({
    slotId: v3SlotId,
    title: z.string().trim().min(1).max(200).optional(),
    caption: shortText.optional(),
    insertAfter: shortText.optional(),
    insertAfterIndex: z.number().int().min(1).max(500).optional(),
    prompt: longText.optional(),
    sourceHint: longText.optional(),
    mode: v3SlotMode.optional(),
    status: z.enum(['pending', 'skipped']).optional(),
  }),
  'v3/visuals/generateSlot': scopedRevision.extend({
    slotId: v3SlotId,
    prompt: longText.optional(),
  }),
  'v3/visuals/uploadSlot': scopedRevision.extend({
    slotId: v3SlotId,
    base64: uploadPayload.shape.base64,
    mime: uploadPayload.shape.mime,
    reference: v3ImageSlot.shape.reference,
    insertIntoMarkdown: z.boolean().default(true),
  }),
  'v3/visuals/removeSlotImage': scopedRevision.extend({
    slotId: v3SlotId,
    removeFromMarkdown: z.boolean().default(true),
  }),
  'v3/visuals/generateCover': scopedRevision.extend({
    variant: z.enum(['wide', 'square', 'both']),
    prompt: coverPromptText.optional(),
    coverFraming: v3CoverFraming.optional(),
    coverHeadline: shortText.optional(),
    coverSubline: shortText.optional(),
    coverLabel: shortText.optional(),
    coverType: v3CoverType.optional(),
  }),
  'v3/visuals/uploadCover': scopedRevision.extend({
    variant: z.enum(['wide', 'square']),
    base64: uploadPayload.shape.base64,
    mime: uploadPayload.shape.mime,
  }),
  'v3/visuals/updateCoverCrop': scopedRevision.extend({
    shareMode: z.enum(['sync-crop', 'independent']).optional(),
    cropX: percent.optional(),
    cropY: percent.optional(),
    widePrompt: coverPromptText.optional(),
    squarePrompt: longText.optional(),
    coverFraming: v3CoverFraming.optional(),
    coverHeadline: shortText.optional(),
    coverSubline: shortText.optional(),
    coverLabel: shortText.optional(),
    coverType: v3CoverType.optional(),
    visualSubject: shortText.optional(),
  }),
} as const;

export type V3VisualCommand = keyof typeof v3VisualCommands;

export interface V3VisualPackageResult {
  files: Array<{ filename: string; mime: string; base64: string }>;
  guideMarkdown: string;
  missing: string[];
}

export interface V3VisualImagePreview {
  imageId: string;
  dataUrl: string;
  mime: string;
  bytes: number;
  provider: string;
  model: string;
  filename?: string;
  wechatStatus?: 'ready' | 'adapting' | 'needs-action';
  wechatNote?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  originalBytes?: number;
  wechatBytes?: number;
}

export interface V3VisualView {
  plan: V3VisualPlan;
  article: {
    id: string;
    title: string;
    digest: string;
    theme: string;
    updatedAt: string;
    coverImageId?: string;
    bodyImageIds: string[];
    charCount: number;
    markdown?: string;
  };
  paragraphs?: V3ArticleParagraph[];
  slotPlacements?: Record<string, V3SlotPlacementInfo>;
  previews: Record<string, V3VisualImagePreview>;
  imageProviderReady: boolean;
  activeImageProvider: string | null;
  activeImageModel?: string | null;
  positionsStale?: boolean;
  textModelReady: boolean;
  activeTextModel: string | null;
}
