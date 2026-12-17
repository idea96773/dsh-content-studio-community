import { createHash, randomUUID } from 'node:crypto';
import {
  v3VisualCommands,
  v3VisualPlan,
  type V3CoverFraming,
  type V3CoverType,
  type V3ImageSlot,
  type V3SlotId,
  type V3VisualCommand,
  type V3VisualImagePreview,
  type V3VisualPackageResult,
  type V3VisualPlan,
  type V3VisualView,
} from '../shared/v3-visuals';
import {
  extractVisualParagraphs,
  insertImageAfterParagraph,
  resolveSlotPlacement,
} from '../shared/visual-paragraphs';
import type { ArticleDetail } from '../shared/contract';
import { CREDENTIAL_REFS, DEFAULT_PROVIDER_MODELS } from '../shared/image-provider-ids';
import { assertBusinessData } from './credential-write-guard';
import type { ImageRecord } from './domain';
import { decodeDocument } from './library-decoder';
import { LocalImageError } from './providers/image-response';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import type { WeWriteService } from './service';
import { WewriteServiceError } from './service-errors';
import { methodAssets } from './method-context';
import { assembleWechatCoverRenderPrompt } from './v3-methods';
import { manuscriptSourceHint, sourceParts } from '../shared/visual-sources';
import { publicFetch, readBoundedBytes } from './outbound-http';

export const visualsDomain = {
  name: 'dsh_studio_v3_visuals',
  version: 1,
  tables: { plans: { valueSchema: v3VisualPlan } },
} as const;

interface VisualsAccess {
  active(account: string): void;
  lock<T>(fn: () => Promise<T>): Promise<T>;
  writer(account: string): Promise<WeWriteService>;
  audience(account: string): Promise<string>;
  allowsArticle(account: string, articleId: string, purpose: 'local' | 'generation' | 'image', provider?: string): Promise<boolean>;
}

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const SLOT_IDS: readonly V3SlotId[] = ['slot_1', 'slot_2', 'slot_3'];
const nowIso = () => new Date().toISOString();
const planKey = (account: string, articleId: string) => `${account}.${articleId}`;
const conflict = () => new WewriteServiceError('visual-conflict', '配图方案已更新，请刷新后再操作');

const manuscriptHash = (article: ArticleDetail) => createHash('sha256').update(article.markdown).digest('hex');
function positionsStale(plan: V3VisualPlan, article: ArticleDetail) {
  return plan.markdownHash ? plan.markdownHash !== manuscriptHash(article) : plan.articleUpdatedAt !== article.updatedAt;
}
function checkPositions(plan: V3VisualPlan, article: ArticleDetail) {
  if (positionsStale(plan,article)) throw Error('母稿已修改，请更新配图位置');
}
async function imageRoute(writer: WeWriteService, snapshot?: Awaited<ReturnType<WeWriteService['getConfig']>>) {
  const config = snapshot ?? await writer.getConfig();
  const entries = writer.settings.imageProviders;
  const eligible = entries[0]?.providerId === 'youchuang' ? entries.slice(0,1) : entries.filter(e => e.providerId !== 'youchuang');
  const entry = eligible.find(e => config.credentials[e.providerId === 'youchuang' ? CREDENTIAL_REFS.image('youchuang') : e.credentialRef]?.configured);
  return entry ? { providerId: entry.providerId, model: entry.model || DEFAULT_PROVIDER_MODELS[entry.providerId] } : undefined;
}
async function cropCover(writer: WeWriteService, source: ImageRecord, variant: 'wide'|'square', x=50, y=50) {
  const png = await decodeDocument(`cover-${variant}:${x}:${y}`, Buffer.from(source.base64, 'base64'));
  return writer.storeUploadedImage({ articleId: source.articleId, kind: 'cover', mime: png.mime,
    base64: png.base64, prompt: source.prompt, origin: source });
}

function publication(writer: WeWriteService, record: ImageRecord, wide: boolean, x=50, y=50) {
  if (wide && record.originalImageId) return Promise.resolve(record);
  return writer.wechatVariant(record, wide ? `wechat-wide:${x}:${y}` : 'wechat-body');
}

function extractAnchorHeadings(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const found: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('# ')) continue;
    const h = line.match(/^#{2,3}\s+(.+)$/);
    if (h?.[1]) {
      found.push(h[1].replace(/[*`]/g, '').trim());
      continue;
    }
    const bold = line.match(/^\*\*([^*\n]{4,36})\*\*$/);
    if (bold?.[1]) found.push(bold[1].trim());
  }
  return found.length ? found.slice(0, 6) : lines.map(s=>s.trim()).filter(s=>s && !s.startsWith('#') && !s.startsWith('![')).slice(0,3).map(s=>s.slice(0,160));
}

function sanitizeFilePart(text: string, fallback: string): string {
  const cleaned = text
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return cleaned || fallback;
}

function extFromMime(mime: string): string {
  if (/jpeg|jpg/i.test(mime)) return 'jpg';
  if (/webp/i.test(mime)) return 'webp';
  return 'png';
}

function inferCoverType(title: string, markdown: string): V3CoverType {
  const hay = `${title}\n${markdown.slice(0, 1200)}`;
  if (/误区|真相|别再|骗局|附条件|谣言|辟谣|别急/.test(hay)) return 'myth';
  if (/研究|临床|试验|指南|论文|数据| Lancet|NEJM|JAMA/i.test(hay)) return 'study';
  if (/机制|原理|为什么|怎么引起|代谢|胰岛素|细胞/.test(hay)) return 'mechanism';
  return 'decision';
}

function suggestCoverHeadline(title: string): string {
  const clean = title.replace(/[“”"《》]/g, '').trim();
  if (clean.length <= 16) return clean || '知识解读专题解读';
  const split = clean.split(/[？?！!：:，,]/).map((s) => s.trim()).filter(Boolean);
  if (split[0] && split[0].length >= 6 && split[0].length <= 16) return split[0];
  return clean.slice(0, 15);
}

export function buildEditorialCoverPrompt(opts: {
  title: string;
  headline?: string;
  subline?: string;
  label?: string;
  coverType?: V3CoverType;
  framing?: V3CoverFraming;
  wideLayoutPattern?: string;
  visualConcept?: string;
  visualSubject?: string;
  composition?: string;
  colorMaterial?: string;
  factualConstraints?: string;
}): string {
  const framing: V3CoverFraming = opts.framing ?? 'wide';
  const coverType: V3CoverType = opts.coverType ?? 'myth';
  const headline = (opts.headline || suggestCoverHeadline(opts.title)).trim();
  const subline = opts.subline?.trim() || '';
  return assembleWechatCoverRenderPrompt({
    framing,
    articleTitle: opts.title,
    coverType,
    coverHeadline: headline,
    coverSubline: subline,
    coverLabel: opts.label,
    wideLayoutPattern: opts.wideLayoutPattern,
    visualConcept: opts.visualConcept,
    visualSubject: opts.visualSubject,
    composition: opts.composition,
    colorMaterial: opts.colorMaterial,
    factualConstraints: opts.factualConstraints,
  });
}

function buildDefaultVisualPlan(account: string, article: ArticleDetail): V3VisualPlan {
  const headings = extractAnchorHeadings(article.markdown);
  const paragraphs = extractVisualParagraphs(article.markdown);
  const title = article.title.trim() || '当前稿件';
  const coverType = inferCoverType(title, article.markdown);
  const coverHeadline = suggestCoverHeadline(title);
  const coverSubline = article.digest.trim().slice(0, 18);
  const templates = [
    {
      title: headings[0] ? `核心图解：${headings[0]}` : '核心机制与关键数据对照图',
      insertAfter: headings[0] ?? '',
      purpose: '首屏承接核心观点，降低阅读门槛',
      scene: `围绕《${title}》的核心概念与关键数据设计双栏对照信息图，信息层级清晰、留白充足`,
      caption: headings[0] ? `图 1 · ${headings[0]}` : '图 1 · 核心概念与关键数据对照',
      prompt: `克制的清晰的编辑信息图，主题：${headings[0] || title}，双栏对比结构，柔和浅蓝与暖黄强调，干净白底留白，无乱码文字与水印`,
    },
    {
      title: headings[1] ? `要点拆解：${headings[1]}` : '患者/读者分步核对清单卡',
      insertAfter: headings[1] ?? '',
      purpose: '结构化呈现判断标准或核对步骤，便于收藏转发',
      scene: `将《${title}》中的核心条件或核对步骤整理为 3 步卡片清单，突出重点边界`,
      caption: headings[1] ? `图 2 · ${headings[1]}` : '图 2 · 核心条件与核对清单',
      prompt: `三步卡片式知识解读清单插图，主题：${headings[1] || title}，编号圆点结构，清爽浅灰绿与雾蓝配色，适合手机端 375px 窄屏浏览，无乱码文字`,
    },
    {
      title: headings[2] ? `边界提醒：${headings[2]}` : '风险边界与合规避坑提醒图',
      insertAfter: headings[2] ?? '',
      purpose: '文末强化风险边界与行动提醒，避免过度解读',
      scene: `用温和警示色卡片呈现《${title}》文末关键边界与注意事项，强调理性评估与规范就医`,
      caption: headings[2] ? `图 3 · ${headings[2]}` : '图 3 · 边界与注意事项提醒',
      prompt: `温和警示风格知识解读提醒图，主题：${headings[2] || title}，浅暖黄边框与清晰图标模块，克制专业不制造恐慌，无水印`,
    },
  ];

  const slots: V3ImageSlot[] = SLOT_IDS.map((slotId, index) => {
    const t = templates[index];
    const boundId = article.bodyImageIds[index];
    const inserted = Boolean(boundId && article.markdown.includes(`(${boundId})`));
    const anchor = (t.insertAfter || headings.at(-1) || article.markdown.trim().split('\n')[0]).slice(0, 300);
    const placement = resolveSlotPlacement(paragraphs, {
      order: index + 1,
      title: t.title,
      insertAfter: anchor,
      imageId: boundId,
      insertedInMarkdown: inserted,
    });
    return {
      slotId,
      order: (index + 1) as 1 | 2 | 3,
      title: t.title.slice(0, 200),
      insertAfter: anchor,
      ...(placement.paragraphIndex ? { insertAfterIndex: placement.paragraphIndex } : {}),
      placementState: placement.state,
      purpose: t.purpose,
      scene: t.scene,
      caption: t.caption.slice(0, 300),
      mode: 'ai-infographic',
      prompt: t.prompt,
      sourceHint: '',
      status: boundId ? 'ready' : 'pending',
      ...(boundId ? { imageId: boundId } : {}),
      insertedInMarkdown: inserted,
    };
  });

  return {
    account_id: account,
    articleId: article.id,
    revision: 0,
    articleUpdatedAt: article.updatedAt,
    markdownHash: manuscriptHash(article),
    styleLabel: '知识解读雾蓝信息图',
    slots,
    extraSuggestions: [],
    covers: {
      widePrompt: buildEditorialCoverPrompt({ title, headline: coverHeadline, subline: coverSubline, coverType, framing: 'wide' }),
      squarePrompt: `微信公众号 1:1 转发方图封面，主题《${title}》，主体居中醒目，小尺寸缩略图清晰可辨`,
      coverFraming: 'wide',
      coverHeadline,
      coverSubline,
      coverType,
      ...(article.coverImageId ? { wideImageId: article.coverImageId } : {}),
      shareMode: 'sync-crop',
      cropX: 50,
      cropY: 50,
    },
    updatedAt: nowIso(),
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function upsertSlotImageInMarkdown(
  markdown: string,
  insertAfter: string,
  caption: string,
  imageId: string,
  previousImageId?: string,
): string {
  const safeCaption = caption.replace(/[\r\n[\]]/g, ' ').trim() || '正文配图';
  const imgLine = `![${safeCaption}](${imageId})`;
  // A replacement follows the current anchor even if an earlier draft used another paragraph.
  let body = markdown;
  for (const id of new Set([imageId, previousImageId])) {
    if (id && body.includes('(' + id + ')')) body = removeSlotImageFromMarkdown(body, id);
  }
  const lines = body.split(/\r?\n/);
  const anchor = insertAfter.trim();
  if (anchor) {
    const matches = lines.flatMap((line,i) => !line.trimStart().startsWith('![') && line.includes(anchor) ? [i] : []);
    const idx = matches.length === 1 ? matches[0] : -1;
    if (idx !== -1) {
      let insertAt = idx + 1;
      while (insertAt < lines.length && lines[insertAt].trim() === '') insertAt += 1;
      // Insert after the first content paragraph following the heading if the anchor itself is a heading
      const isHeading = /^(?:#{1,4}\s+.+|\*\*[^*\n]+\*\*)$/.test(lines[idx].trim());
      if (isHeading && insertAt < lines.length) {
        while (insertAt < lines.length && lines[insertAt].trim() !== '') insertAt += 1;
      } else {
        insertAt = idx + 1;
      }
      lines.splice(insertAt, 0, '', imgLine, '');
      return lines.join('\n').replace(/\n{3,}/g, '\n\n');
    }
  }
  throw Error('正文中找不到唯一插入位置，请编辑配图位置后重试');
}

export function removeSlotImageFromMarkdown(markdown: string, imageId: string): string {
  const re = new RegExp(`\\n*!\\[[^\\]]*\\]\\(${escapeRegExp(imageId)}\\)\\n*`, 'g');
  return markdown.replace(re, '\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

async function decodeAndVerifyUpload(base64Raw: string, declared: string): Promise<{ base64: string; mime: string }> {
  const cleaned = base64Raw.replace(/^data:image\/[a-z+]+;base64,/i, '').replace(/\s+/g, '');
  if (!cleaned) throw new WewriteServiceError('image-invalid', '上传的图片文件为空');
  if (cleaned.length > 4 * Math.ceil(MAX_UPLOAD_BYTES / 3)) {
    throw new WewriteServiceError('image-invalid', '单张图片不能超过 8 MiB，请压缩后重试');
  }
  const bytes = Buffer.from(cleaned, 'base64');
  if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) throw new WewriteServiceError('image-invalid', '图片内容无效，请重新选择 PNG / JPG / WebP 文件');
  const decoded = await decodeDocument('raster', bytes).catch(() => null);
  if (!decoded || decoded.mime !== declared.toLowerCase().replace('image/jpg','image/jpeg') || bytes.toString('base64') !== cleaned || !/^image\/(png|jpeg|webp)$/.test(decoded.mime)) {
    throw new WewriteServiceError('image-invalid', '图片解码失败，仅支持有效的 PNG / JPEG / WebP 栅格图片');
  }
  return { base64: bytes.toString('base64'), mime: decoded.mime };
}

export class V3VisualsService {
  private readonly generating = new Set<string>();
  private domain?: Promise<StorageDomainHandle>;
  constructor(
    private readonly domains: StorageDomainService,
    private readonly access: VisualsAccess,
  ) {}

  private open() {
    this.domain ??= this.domains.open(visualsDomain).catch((error: unknown) => {
      this.domain = undefined;
      throw error;
    });
    return this.domain;
  }

  private async getStored(account: string, articleId: string): Promise<V3VisualPlan | undefined> {
    const raw = (await this.open()).table('plans').get(planKey(account, articleId));
    return raw === undefined ? undefined : v3VisualPlan.parse(raw);
  }

  private async putStored(plan: V3VisualPlan): Promise<void> {
    await (await this.open()).table('plans').put(planKey(plan.account_id, plan.articleId), v3VisualPlan.parse(plan));
  }

  private syncPlanWithArticle(plan: V3VisualPlan, article: ArticleDetail): V3VisualPlan {
    const bodySet = new Set(article.bodyImageIds);
    const slots = plan.slots.map((slot) => {
      const validImageId = slot.imageId && bodySet.has(slot.imageId) ? slot.imageId : undefined;
      const inserted = Boolean(validImageId && article.markdown.includes(`(${validImageId})`));
      const status = validImageId ? 'ready' as const : slot.status === 'skipped' ? 'skipped' as const : 'pending' as const;
      return {
        ...slot,
        status,
        ...(validImageId ? { imageId: validImageId } : { imageId: undefined }),
        insertedInMarkdown: inserted,
      };
    });
    return {
      ...plan,
      slots,
      covers: {
        ...plan.covers,
        wideImageId: article.coverImageId,
        wideOriginalImageId: plan.covers.wideImageId === article.coverImageId ? plan.covers.wideOriginalImageId : undefined,
        wideWechatImageId: plan.covers.wideImageId === article.coverImageId ? plan.covers.wideWechatImageId : undefined,
        shareImageId: plan.covers.shareMode === 'sync-crop' && plan.covers.cropFromId !== article.coverImageId
          ? undefined : plan.covers.shareImageId,
      },
    };
  }

  private async buildView(account: string, writer: WeWriteService, article: ArticleDetail, plan: V3VisualPlan): Promise<V3VisualView> {
    const synced = this.syncPlanWithArticle(plan, article);
    const paragraphs = extractVisualParagraphs(article.markdown);
    const slotPlacements: Record<string, ReturnType<typeof resolveSlotPlacement>> = {};
    for (const slot of synced.slots) {
      slotPlacements[slot.slotId] = resolveSlotPlacement(paragraphs, slot);
    }

    const ids = new Set<string>();
    if (article.coverImageId) ids.add(article.coverImageId);
    if (synced.covers.wideImageId) ids.add(synced.covers.wideImageId);
    if (synced.covers.shareImageId) ids.add(synced.covers.shareImageId);
    for (const slot of synced.slots) {
      if (slot.imageId) ids.add(slot.imageId);
    }
    const previews: Record<string, V3VisualImagePreview> = {};
    for (const id of ids) {
      const rec = writer.readImageRecord(id);
      if (!rec || rec.articleId !== article.id || !rec.base64) continue;
      const bytes = Buffer.byteLength(rec.base64, 'base64');
      const isCover = rec.kind === 'cover' || id === article.coverImageId || id === synced.covers.wideImageId;
      const slotMatch = synced.slots.find((s) => s.imageId === id);
      const ext = extFromMime(rec.mime);
      const filename = isCover
        ? id === synced.covers.shareImageId && id !== article.coverImageId
          ? `00-分享方图.${ext}`
          : `00-公众号封面.${ext}`
        : slotMatch
          ? `0${slotMatch.order}-${sanitizeFilePart(slotMatch.title, `配图${slotMatch.order}`)}.${ext}`
          : `${id}.${ext}`;
      const published = await publication(writer, rec, id === article.coverImageId, synced.covers.cropX, synced.covers.cropY).catch(() => undefined);
      const original = rec.originalImageId ? writer.readImageRecord(rec.originalImageId) : rec;
      const originalBytes = original?.articleId === article.id ? Buffer.byteLength(original.base64,'base64') : undefined;
      const wechatBytes = published && Buffer.byteLength(published.base64,'base64');
      previews[id] = {
        imageId: rec.id,
        dataUrl: `data:${rec.mime};base64,${rec.base64}`,
        mime: rec.mime,
        bytes,
        provider: rec.provider,
        model: rec.model,
        filename,
        originalBytes, wechatBytes, sourceWidth:published?.dimensions?.sourceWidth, sourceHeight:published?.dimensions?.sourceHeight,
        wechatStatus: published ? 'ready' : 'needs-action',
        wechatNote: published ? `微信发布版就绪 · ${Math.ceil(wechatBytes! / 1024)} KB ${extFromMime(published.mime).toUpperCase()}` : '微信发布版生成失败，请检查本机图片解码器或重新上传',
      };
    }
    const config = await writer.getConfig();
    const route = await imageRoute(writer, config);
    const activeImageProvider = route?.providerId ?? null;
    const llm = config.settings.llmDefault;
    const textModelReady = Boolean(llm.provider && llm.model);
    return {
      plan: synced,
      article: {
        id: article.id,
        title: article.title,
        digest: article.digest,
        theme: article.theme,
        updatedAt: article.updatedAt,
        ...(article.coverImageId ? { coverImageId: article.coverImageId } : {}),
        bodyImageIds: [...article.bodyImageIds],
        charCount: article.markdown.replace(/\s+/g, '').length,
        markdown: article.markdown,
      },
      paragraphs,
      slotPlacements,
      previews,
      imageProviderReady: Boolean(activeImageProvider),
      activeImageProvider,
      activeImageModel: route?.model ?? null,
      positionsStale: positionsStale(plan, article),
      textModelReady,
      activeTextModel: textModelReady ? `${llm.provider} / ${llm.model}` : null,
    };
  }

  async progress(account:string,writer:WeWriteService,article:ArticleDetail){
    const stored=await this.getStored(account,article.id);
    const plan=stored && this.syncPlanWithArticle(stored,article);
    const available=(id:string|undefined)=>{
      const image=id && writer.readImageRecord(id);
      return !!image && image.articleId===article.id && !!image.base64;
    };
    return {started:!!plan?.revision, totalSlots:plan?.slots.length ?? 0,
      readySlots:plan?.slots.filter(s=>s.status==='ready' && available(s.imageId)).length ?? 0,
      skippedSlots:plan?.slots.filter(s=>s.status==='skipped').length ?? 0,
      coverReady:available(article.coverImageId) && available(plan?.covers.shareImageId),
      stale:!!plan?.revision && positionsStale(plan,article)};
  }

  private async ensurePlan(account: string, article: ArticleDetail): Promise<V3VisualPlan> {
    const existing = await this.getStored(account, article.id);
    if (existing) return this.syncPlanWithArticle(existing, article);
    const plan = buildDefaultVisualPlan(account, article);
    await this.putStored(plan);
    return plan;
  }

  private async checkAccess(account: string, articleId: string, purpose: 'local' | 'generation' | 'image', provider?: string) {
    if (!(await this.access.allowsArticle(account, articleId, purpose, provider))) {
      throw new WewriteServiceError('source-rights-required', '当前稿件关联的素材授权已变化，请核对后再继续');
    }
  }

  async dispatch(method: V3VisualCommand, raw: unknown, signal: AbortSignal) {
    if (method === 'v3/visuals/checkSource' || method === 'v3/visuals/findPapers') {
      const req = v3VisualCommands[method].parse(raw);
      assertBusinessData(req);
      const authorize = () => this.access.lock(async () => {
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const plan = await this.getStored(req.account_id, req.articleId);
        if (plan?.revision !== req.revision) throw conflict();
        const slot = plan.slots.find(s => s.slotId === req.slotId);
        if (slot?.mode !== 'real-reference') throw Error('请先选择真实资料图');
        if ('url' in req && !sourceParts(slot.sourceHint).some(p => p.href === req.url))
          throw Error('请先保存本图的来源链接');
      });
      await authorize();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      if ('query' in req) {
        const endpoint = new URL('https://api.crossref.org/works');
        endpoint.search = new URLSearchParams({ 'query.bibliographic': req.query, rows: '3', select: 'title,DOI' }).toString();
        const result = await publicFetch(endpoint, { signal: deadline, redirect: 'error' });
        if (!result.ok) {
          void result.body?.cancel().catch(() => {});
          throw Error(`Crossref 返回 HTTP ${result.status}`);
        }
        const data = JSON.parse((await readBoundedBytes(result, 128 * 1024, { signal: deadline })).toString('utf8'));
        if (!Array.isArray(data?.message?.items)) throw Error('Crossref 响应缺少检索结果');
        const papers: { title: string; url: string }[] = [];
        for (const item of data.message.items.slice(0, 3)) {
          if (typeof item?.title?.[0] !== 'string' || typeof item.DOI !== 'string' || !/^10\.\d{4,9}\/[^\s?#]+$/iu.test(item.DOI)) continue;
          papers.push({ title: item.title[0].slice(0, 300), url: 'https://doi.org/' + item.DOI.split('/').map(encodeURIComponent).join('/') });
        }
        await authorize();
        return { papers };
      }
      const response = await publicFetch(req.url, { method: 'GET', signal: deadline });
      void response.body?.cancel().catch(() => {});
      await authorize();
      const page = /^(?:text\/html|application\/(?:xhtml\+xml|pdf))(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '');
      return { status: response.status, reachable: response.ok && page };
    }
    if (method === 'v3/visuals/plan') return this.runPlan(v3VisualCommands[method].parse(raw), signal);
    if (method === 'v3/visuals/planCover') return this.runPlanCover(v3VisualCommands[method].parse(raw), signal);
    if (method === 'v3/visuals/generateSlot' || method === 'v3/visuals/generateCover') {
      const req = v3VisualCommands[method].parse(raw);
      const key = planKey(req.account_id,req.articleId);
      if (this.generating.has(key)) throw Error('本稿已有生图请求进行中');
      this.generating.add(key);
      try {
        return await ('slotId' in req ? this.runGenerateSlot(req,signal) : this.runGenerateCover(req,signal));
      } finally { this.generating.delete(key); }
    }

    return this.access.lock(async () => {
      signal.throwIfAborted();
      if (method === 'v3/visuals/read') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const plan = await this.ensurePlan(req.account_id, article);
        return this.buildView(req.account_id, writer, article, plan);
      }

      if (method === 'v3/visuals/downloadAsset') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const plan = await this.ensurePlan(req.account_id, article);
        const wide = req.imageId === article.coverImageId;
        const slot = plan.slots.find(s => s.imageId === req.imageId);
        const rec = writer.readImageRecord(req.imageId);
        if ((!wide && !slot) || !rec || rec.articleId !== article.id) throw Error('当前稿件未绑定此图片');
        const file = req.variant === 'wechat' ? await publication(writer,rec,wide,plan.covers.cropX,plan.covers.cropY)
          : rec.originalImageId ? writer.readImageRecord(rec.originalImageId) : rec;
        if (!file || file.articleId !== article.id) throw Error('原图不可用');
        const stem = wide ? '00-公众号封面' : `0${slot!.order}-${sanitizeFilePart(slot!.title,'配图')}`;
        return {filename: stem + (req.variant === 'original' ? '-原图.' : '.') + extFromMime(file.mime), mime:file.mime, base64:file.base64};
      }
      if (method === 'v3/visuals/exportPackage') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const plan = await this.ensurePlan(req.account_id, article);
        const paragraphs = extractVisualParagraphs(article.markdown);
        const files: V3VisualPackageResult['files'] = [];
        const missing: string[] = [];
        const guideLines: string[] = [
          `# 《${article.title}》配图插入说明`,
          '',
          `- 导出时间：${new Date().toLocaleString('zh-CN')}`,
          `- 文章段落数：共 ${paragraphs.length} 段`,
          '',
          '## 一、公众号封面（2.35:1）',
        ];

        const boundCover = article.coverImageId ? writer.readImageRecord(article.coverImageId) : undefined;
        const wideRec = boundCover?.articleId === article.id ? await publication(writer,boundCover,true,plan.covers.cropX,plan.covers.cropY) : undefined;
        if (wideRec && wideRec.articleId === article.id && wideRec.base64) {
          const ext = extFromMime(wideRec.mime);
          const filename = `00-公众号封面.${ext}`;
          files.push({ filename, mime: wideRec.mime, base64: wideRec.base64 });
          guideLines.push(`- 文件名：\`${filename}\`（建议作为公众号 2.35:1 大封面，由微信按焦点 ${plan.covers.cropX}% 自动裁切 1:1 分享方图）`);
          if (plan.covers.coverHeadline) guideLines.push(`- 封面主标题：${plan.covers.coverHeadline}`);
        } else {
          missing.push('00-公众号封面（尚未生成或上传 2.35:1 大封面）');
          guideLines.push('- 状态：暂未生成或上传 2.35:1 大封面');
        }

        guideLines.push('', '## 二、正文插图顺序与插入位置');
        const orderedSlots = [...plan.slots]
          .map((slot) => ({ slot, placement: resolveSlotPlacement(paragraphs, slot) }))
          .sort((a, b) => (a.placement.paragraphIndex ?? 999) - (b.placement.paragraphIndex ?? 999) || a.slot.order - b.slot.order);

        let seq = 1;
        for (const { slot, placement } of orderedSlots) {
          const para = placement.paragraphIndex ? paragraphs.find((p) => p.index === placement.paragraphIndex) : undefined;
          const attached = slot.imageId ? writer.readImageRecord(slot.imageId) : undefined;
          const rec = attached?.articleId === article.id ? await publication(writer,attached,false) : undefined;
          if (rec && rec.articleId === article.id && rec.base64) {
            const ext = extFromMime(rec.mime);
            const prefix = String(seq++).padStart(2, '0');
            const filename = `${prefix}-${sanitizeFilePart(slot.title, `配图${slot.order}`)}.${ext}`;
            files.push({ filename, mime: rec.mime, base64: rec.base64 });
            guideLines.push(
              `### ${filename}`,
              `- 插入位置：${para ? `第 ${para.index} 段后（「${para.text.slice(0, 36)}…」）` : `位置待确认（原线索：${slot.insertAfter || '未指定'}）`}`,
              `- 图注：${slot.caption || `图 ${slot.order} · ${slot.title}`}`,
              ...(slot.reference?.url ? [`- 来源记录：${slot.reference.url}（编辑已确认使用授权）`] : []),
              '',
            );
          } else {
            const reason = slot.status === 'skipped' ? '已主动跳过' : '待生成或上传';
            missing.push(`图 ${slot.order} · ${slot.title}（${reason}）`);
            guideLines.push(
              `### [缺图] 图 ${slot.order} · ${slot.title}`,
              `- 状态：${reason}`,
              `- 计划插入位置：${para ? `第 ${para.index} 段后` : slot.insertAfter || '待定'}`,
              '',
            );
          }
        }

        if (missing.length) {
          guideLines.push('## 三、缺图说明', ...missing.map((m) => `- ${m}`), '');
        }
        return { files, guideMarkdown: guideLines.join('\n'), missing } satisfies V3VisualPackageResult;
      }

      if (method === 'v3/visuals/placeSlot') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        let article = writer.getArticle(req.articleId);
        const current = await this.ensurePlan(req.account_id, article);
        if (current.revision !== req.revision) throw conflict();
        const targetSlot = current.slots.find((s) => s.slotId === req.slotId)!;
        const paragraphs = extractVisualParagraphs(article.markdown);
        const para = paragraphs.find((p) => p.index === req.paragraphIndex);
        if (!para) throw Error(`正文中未找到第 ${req.paragraphIndex} 段，请刷新后重试`);

        let insertedInMarkdown = targetSlot.insertedInMarkdown;
        if (targetSlot.imageId && article.bodyImageIds.includes(targetSlot.imageId)) {
          const placed = insertImageAfterParagraph(
            article.markdown,
            req.paragraphIndex,
            targetSlot.caption || targetSlot.title,
            targetSlot.imageId,
          );
          article = await writer.replaceArticleImages(article.id, {
            bodyImageIds: [...article.bodyImageIds],
            expectedUpdatedAt: article.updatedAt,
            markdown: placed.markdown,
          });
          insertedInMarkdown = true;
        }

        const slots = current.slots.map((s) =>
          s.slotId === req.slotId
            ? {
                ...s,
                insertAfter: para.anchorText,
                insertAfterIndex: req.paragraphIndex,
                placementState: 'anchored' as const,
                insertedInMarkdown,
              }
            : s,
        );
        const next: V3VisualPlan = {
          ...current,
          articleUpdatedAt: article.updatedAt,
          markdownHash: manuscriptHash(article),
          slots,
          revision: current.revision + 1,
          updatedAt: nowIso(),
        };
        await this.putStored(next);
        return this.buildView(req.account_id, writer, article, next);
      }

      if (method === 'v3/visuals/refreshPositions') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id,req.articleId,'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const current = await this.ensurePlan(req.account_id,article);
        if (req.revision !== current.revision) throw conflict();
        const defaults = buildDefaultVisualPlan(req.account_id,article);
        const paragraphs = extractVisualParagraphs(article.markdown);
        const next = { ...current, articleUpdatedAt: article.updatedAt, markdownHash: manuscriptHash(article),
          revision: current.revision+1, updatedAt: nowIso(),
          slots: current.slots.map((slot, i) => {
            const existingCheck = resolveSlotPlacement(paragraphs, slot);
            if (existingCheck.state === 'anchored' && existingCheck.paragraphIndex) {
              return { ...slot, insertAfterIndex: existingCheck.paragraphIndex, placementState: 'anchored' as const };
            }
            return {
              ...slot,
              insertAfter: defaults.slots[i].insertAfter,
              insertAfterIndex: defaults.slots[i].insertAfterIndex,
              placementState: defaults.slots[i].placementState,
            };
          }) };
        await this.putStored(next);
        return this.buildView(req.account_id,writer,article,next);
      }
      if (method === 'v3/visuals/updateSlot') {
        const req = v3VisualCommands[method].parse(raw);
        assertBusinessData(req);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const current = await this.ensurePlan(req.account_id, article);
        if (current.revision !== req.revision) throw conflict();
        const paragraphs = req.insertAfter !== undefined && req.insertAfterIndex === undefined
          ? extractVisualParagraphs(article.markdown)
          : [];
        const slots = current.slots.map((slot) => {
          if (slot.slotId !== req.slotId) return slot;
          if (slot.imageId && req.mode && req.mode !== slot.mode) throw Error('请先移除槽位图片，再更改来源类型');
          let nextPlacement: Partial<typeof slot> = {};
          if (req.insertAfterIndex !== undefined) {
            nextPlacement = { insertAfterIndex: req.insertAfterIndex, placementState: 'anchored' as const };
          } else if (req.insertAfter !== undefined) {
            const resolved = resolveSlotPlacement(paragraphs, { ...slot, insertAfter: req.insertAfter, insertAfterIndex: undefined });
            nextPlacement = {
              insertAfterIndex: resolved.state === 'anchored' && resolved.paragraphIndex ? resolved.paragraphIndex : undefined,
              placementState: resolved.state,
            };
          }
          return {
            ...slot,
            ...(req.title !== undefined ? { title: req.title } : {}),
            ...(req.caption !== undefined ? { caption: req.caption } : {}),
            ...(req.insertAfter !== undefined ? { insertAfter: req.insertAfter } : {}),
            ...nextPlacement,
            ...(req.prompt !== undefined ? { prompt: req.prompt } : {}),
            ...(req.sourceHint !== undefined ? { sourceHint: req.sourceHint } : {}),
            ...(req.mode !== undefined ? { mode: req.mode } : {}),
            ...(req.status !== undefined ? { status: req.status } : {}),
          };
        });
        const next: V3VisualPlan = { ...current, slots, revision: current.revision + 1, updatedAt: nowIso() };
        await this.putStored(next);
        return this.buildView(req.account_id, writer, article, next);
      }

      if (method === 'v3/visuals/uploadSlot') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const decoded = await decodeAndVerifyUpload(req.base64,req.mime);
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const current = await this.ensurePlan(req.account_id, article);
        if (current.revision !== req.revision) throw conflict();
        const slot = current.slots.find((s) => s.slotId === req.slotId)!;
        checkPositions(current,article);
        if (slot.mode === 'real-reference' && !req.reference) throw Error('请填写真实资料的原始来源并确认使用授权');
        if (article.bodyImageIds.length >= 10 && !slot.imageId) throw Error('稿件已达正文图数量上限');
        const record = await writer.storeUploadedImage({
          articleId: article.id,
          kind: 'body',
          mime: decoded.mime,
          base64: decoded.base64,
          prompt: slot.caption || slot.title,
        });
        const nextBodyIds = [
          ...article.bodyImageIds.filter((id) => id !== slot.imageId && id !== record.id),
          record.id,
        ].slice(-10);
        let nextMarkdown: string | undefined;
        let inserted = false;
        let placementState: 'anchored' | 'needs-confirmation' = 'anchored';
        if (req.insertIntoMarkdown) {
          try {
            if (slot.insertAfterIndex) {
              nextMarkdown = insertImageAfterParagraph(article.markdown, slot.insertAfterIndex, slot.caption || slot.title, record.id, slot.imageId).markdown;
            } else {
              nextMarkdown = upsertSlotImageInMarkdown(article.markdown, slot.insertAfter, slot.caption || slot.title, record.id, slot.imageId);
            }
            inserted = true;
          } catch {
            // Preserve the uploaded image cleanly and ask user to pick paragraph visually!
            nextMarkdown = undefined;
            inserted = false;
            placementState = 'needs-confirmation';
          }
        }
        const updatedArticle = await writer.replaceArticleImages(article.id, {
          bodyImageIds: nextBodyIds,
          expectedUpdatedAt: article.updatedAt,
          markdown: nextMarkdown,
        });
        const slots = current.slots.map((s) =>
          s.slotId === req.slotId
            ? { ...s, status: 'ready' as const, imageId: record.id, reference: req.reference, insertedInMarkdown: inserted, placementState }
            : s,
        );
        const next: V3VisualPlan = {
          ...current,
          articleUpdatedAt: updatedArticle.updatedAt,
          markdownHash: manuscriptHash(updatedArticle),
          slots,
          revision: current.revision + 1,
          updatedAt: nowIso(),
        };
        await this.putStored(next);
        return this.buildView(req.account_id, writer, updatedArticle, next);
      }

      if (method === 'v3/visuals/removeSlotImage') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const writer = await this.access.writer(req.account_id);
        let article = writer.getArticle(req.articleId);
        const current = await this.ensurePlan(req.account_id, article);
        if (current.revision !== req.revision) throw conflict();
        const slot = current.slots.find((s) => s.slotId === req.slotId)!;
        checkPositions(current,article);
        if (slot.imageId) {
          article = await writer.replaceArticleImages(article.id, { expectedUpdatedAt: article.updatedAt,
            bodyImageIds: article.bodyImageIds.filter(id => id !== slot.imageId),
            markdown: req.removeFromMarkdown ? removeSlotImageFromMarkdown(article.markdown,slot.imageId) : undefined });
        }
        const slots = current.slots.map((s) =>
          s.slotId === req.slotId
            ? { ...s, status: 'pending' as const, imageId: undefined, reference: undefined, insertedInMarkdown: false }
            : s,
        );
        const next: V3VisualPlan = {
          ...current,
          articleUpdatedAt: article.updatedAt,
          markdownHash: manuscriptHash(article),
          slots,
          revision: current.revision + 1,
          updatedAt: nowIso(),
        };
        await this.putStored(next);
        return this.buildView(req.account_id, writer, article, next);
      }

      if (method === 'v3/visuals/uploadCover') {
        const req = v3VisualCommands[method].parse(raw);
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'local');
        const decoded = await decodeAndVerifyUpload(req.base64,req.mime);
        const writer = await this.access.writer(req.account_id);
        const article = writer.getArticle(req.articleId);
        const current = await this.ensurePlan(req.account_id, article);
        if (current.revision !== req.revision) throw conflict();
        const record = await writer.storeUploadedImage({
          articleId: article.id,
          kind: 'cover',
          mime: decoded.mime,
          base64: decoded.base64,
          prompt: req.variant === 'wide' ? '用户上传 2.35:1 头条封面' : '用户上传 1:1 分享封面',
        });
        return this.bindCover(req.account_id,writer,article,current,record,req.variant);

      }

      // v3/visuals/updateCoverCrop
      const req = v3VisualCommands['v3/visuals/updateCoverCrop'].parse(raw);
      assertBusinessData(req);
      this.access.active(req.account_id);
      await this.checkAccess(req.account_id, req.articleId, 'local');
      const writer = await this.access.writer(req.account_id);
      let article = writer.getArticle(req.articleId);
      const current = await this.ensurePlan(req.account_id, article);
      if (current.revision !== req.revision) throw conflict();
      const nextFraming: V3CoverFraming = req.coverFraming ?? current.covers.coverFraming ?? 'wide';
      const nextHeadline = req.coverHeadline ?? current.covers.coverHeadline ?? suggestCoverHeadline(article.title);
      const nextSubline = req.coverSubline ?? current.covers.coverSubline ?? '';
      const nextLabel = req.coverLabel ?? current.covers.coverLabel ?? '';
      const nextCoverType = req.coverType ?? current.covers.coverType ?? inferCoverType(article.title, article.markdown);
      const shouldRebuildWidePrompt =
        req.widePrompt === undefined &&
        (req.coverFraming !== undefined ||
          req.coverHeadline !== undefined ||
          req.coverSubline !== undefined ||
          req.coverLabel !== undefined ||
          req.coverType !== undefined);
      const rebuiltWidePrompt = shouldRebuildWidePrompt
        ? buildEditorialCoverPrompt({
            title: article.title,
            headline: nextHeadline,
            subline: nextSubline,
            label: nextLabel,
            coverType: nextCoverType,
            framing: nextFraming,
            wideLayoutPattern: current.covers.wideLayoutPattern,
            visualConcept: current.covers.visualConcept,
            visualSubject: req.visualSubject ?? current.covers.visualSubject,
            composition: current.covers.composition,
            colorMaterial: current.covers.colorMaterial,
            factualConstraints: current.covers.factualConstraints,
          })
        : undefined;
      const next: V3VisualPlan = {
        ...current,
        covers: {
          ...current.covers,
          ...(req.shareMode !== undefined ? { shareMode: req.shareMode } : {}),
          ...(req.cropX !== undefined ? { cropX: req.cropX } : {}),
          ...(req.cropY !== undefined ? { cropY: req.cropY } : {}),
          ...(req.widePrompt !== undefined ? { widePrompt: req.widePrompt } : rebuiltWidePrompt ? { widePrompt: rebuiltWidePrompt } : {}),
          ...(req.squarePrompt !== undefined ? { squarePrompt: req.squarePrompt } : {}),
          ...(req.coverFraming !== undefined ? { coverFraming: req.coverFraming } : {}),
          ...(req.coverHeadline !== undefined ? { coverHeadline: req.coverHeadline } : {}),
          ...(req.coverSubline !== undefined ? { coverSubline: req.coverSubline } : {}),
          ...(req.coverLabel !== undefined ? { coverLabel: req.coverLabel } : {}),
          ...(req.coverType !== undefined ? { coverType: req.coverType } : {}),
          ...(req.visualSubject !== undefined ? { visualSubject: req.visualSubject } : {}),
        },
        revision: current.revision + 1,
        updatedAt: nowIso(),
      };
      const covers = next.covers;
      const original = covers.wideOriginalImageId && writer.readImageRecord(covers.wideOriginalImageId);
      if (original && original.articleId === article.id && (current.covers.cropX !== covers.cropX || current.covers.cropY !== covers.cropY)) {
        const wide = await publication(writer,original,true,covers.cropX,covers.cropY);
        article = await writer.replaceArticleImages(article.id,{coverImageId:wide.id,expectedUpdatedAt:article.updatedAt});
        covers.wideWechatImageId = covers.wideImageId = wide.id;
      }
      if (current.covers.shareMode === 'independent') covers.independentImageId = current.covers.shareImageId;
      if (covers.shareMode === 'sync-crop') {
        const wide = article.coverImageId && writer.readImageRecord(article.coverImageId);
        if (wide && wide.articleId === article.id && (covers.cropFromId !== wide.id || !covers.shareImageId ||
            current.covers.shareMode !== 'sync-crop' || current.covers.cropX !== covers.cropX || current.covers.cropY !== covers.cropY)) {
          covers.shareImageId = (await cropCover(writer,wide,'square',covers.cropX,covers.cropY)).id;
          covers.cropFromId = wide.id;
        }
      } else {
        covers.shareImageId = covers.independentImageId;
        covers.cropFromId = undefined;
      }
      await this.putStored(next);
      return this.buildView(req.account_id, writer, article, next);
    });
  }

  private async bindCover(account: string, writer: WeWriteService, article: ArticleDetail, current: V3VisualPlan,
    source: ImageRecord, variant: 'wide'|'square') {
    const record = variant === 'wide' ? await publication(writer,source,true,current.covers.cropX,current.covers.cropY)
      : await cropCover(writer,source,variant);
    const covers = { ...current.covers };
    if (variant === 'square') {
      covers.shareMode = 'independent';
      covers.shareImageId = covers.independentImageId = record.id;
      covers.cropFromId = undefined;
    } else {
      covers.wideOriginalImageId = source.id;
      covers.wideWechatImageId = covers.wideImageId = record.id;
      if (covers.shareMode === 'sync-crop') {
        covers.shareImageId = (await cropCover(writer,record,'square',covers.cropX,covers.cropY)).id;
        covers.cropFromId = record.id;
      }
      article = await writer.replaceArticleImages(article.id,{coverImageId:record.id,expectedUpdatedAt:article.updatedAt});
    }
    const next = { ...current, covers, revision: current.revision+1, updatedAt: nowIso() };
    await this.putStored(next);
    return this.buildView(account,writer,article,next);
  }

  private async runPlan(
    req: ReturnType<(typeof v3VisualCommands)['v3/visuals/plan']['parse']>,
    signal: AbortSignal,
  ): Promise<V3VisualView> {
    const prepared = await this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const { provider, model } = writer.settings.llmDefault;
      if (!provider || !model) {
        throw new WewriteServiceError('llm-not-configured', '请先在「模型与设置」中配置默认文本模型，再生成配图方案');
      }
      await this.checkAccess(req.account_id, req.articleId, 'generation', provider);
      const article = writer.getArticle(req.articleId);
      const current = await this.ensurePlan(req.account_id, article);
      if (current.revision !== req.revision) throw conflict();
      const audience = await this.access.audience(req.account_id);
      return { writer, article, current, route: { provider, model }, audience };
    });

    const result = await prepared.writer.generateV3ImagePlan(
      {
        title: prepared.article.title,
        markdown: prepared.article.markdown,
        accountContext: prepared.audience,
      },
      signal,
      prepared.route,
      () => this.access.lock(async () => {
        this.access.active(req.account_id);
        await this.checkAccess(req.account_id, req.articleId, 'generation', prepared.route.provider);
      }),
    );

    return this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const article = writer.getArticle(req.articleId);
      const latest = await this.ensurePlan(req.account_id, article);
      if (latest.revision !== req.revision) throw conflict();
      await this.checkAccess(req.account_id, req.articleId,'generation',prepared.route.provider);
      if (article.updatedAt !== prepared.article.updatedAt) throw conflict();
      const paragraphs = extractVisualParagraphs(article.markdown);
      const slots: V3ImageSlot[] = SLOT_IDS.map((slotId, index) => {
        const planned = result.output.slots[index];
        const prev = latest.slots[index];
        const placement = resolveSlotPlacement(paragraphs, {
          order: index + 1,
          title: planned.title,
          insertAfter: planned.insertAfter,
        });
        const keepImage = prev?.imageId && prev.mode === planned.mode && prev.insertAfter === planned.insertAfter &&
          article.bodyImageIds.includes(prev.imageId) && article.markdown.includes('('+prev.imageId+')') ? prev.imageId : undefined;
        return {
          slotId,
          order: (index + 1) as 1 | 2 | 3,
          title: planned.title,
          insertAfter: planned.insertAfter,
          ...(placement.paragraphIndex ? { insertAfterIndex: placement.paragraphIndex } : {}),
          placementState: placement.state,
          purpose: planned.purpose,
          scene: planned.scene,
          caption: planned.caption,
          mode: planned.mode,
          prompt: planned.prompt,
          sourceHint: manuscriptSourceHint(planned.sourceHint, article.markdown),
          status: keepImage ? 'ready' : 'pending',
          ...(keepImage ? { imageId: keepImage, reference: prev.reference } : {}),
          insertedInMarkdown: Boolean(keepImage && article.markdown.includes(`(${keepImage})`)),
        };
      });
      const next: V3VisualPlan = {
        ...latest,
        articleUpdatedAt: article.updatedAt,
        markdownHash: manuscriptHash(article),
        styleLabel: result.output.styleLabel,
        slots,
        extraSuggestions: result.output.extraSuggestions,
        covers: {
          ...latest.covers,
          widePrompt: result.output.wideCoverPrompt || latest.covers.widePrompt,
          squarePrompt: result.output.squareCoverPrompt || latest.covers.squarePrompt,
        },
        methodVersion: methodAssets().images.promptVersion,
        methodHash: methodAssets().images.promptSha256,
        revision: latest.revision + 1,
        updatedAt: nowIso(),
      };
      await this.putStored(next);
      return this.buildView(req.account_id, writer, article, next);
    });
  }

  private async runPlanCover(
    req: ReturnType<(typeof v3VisualCommands)['v3/visuals/planCover']['parse']>,
    signal: AbortSignal,
  ): Promise<V3VisualView> {
    const prepared = await this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const { provider, model } = writer.settings.llmDefault;
      if (!provider || !model) {
        throw new WewriteServiceError('llm-not-configured', '请先在「模型与设置」中配置默认文本模型，再策划公众号封面');
      }
      await this.checkAccess(req.account_id, req.articleId, 'generation', provider);
      const article = writer.getArticle(req.articleId);
      const current = await this.ensurePlan(req.account_id, article);
      if (current.revision !== req.revision) throw conflict();
      const audience = await this.access.audience(req.account_id);
      const framing: V3CoverFraming = req.coverFraming ?? current.covers.coverFraming ?? 'wide';
      return { writer, article, current, route: { provider, model }, audience, framing };
    });

    const result = await prepared.writer.generateV3CoverPlan(
      {
        title: prepared.article.title,
        markdown: prepared.article.markdown,
        framing: prepared.framing,
        accountContext: prepared.audience,
        userInstruction: req.userInstruction,
      },
      signal,
      prepared.route,
      () =>
        this.access.lock(async () => {
          this.access.active(req.account_id);
          await this.checkAccess(req.account_id, req.articleId, 'generation', prepared.route.provider);
        }),
    );

    return this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const article = writer.getArticle(req.articleId);
      const latest = await this.ensurePlan(req.account_id, article);
      if (latest.revision !== req.revision || article.updatedAt !== prepared.article.updatedAt) throw conflict();
      await this.checkAccess(req.account_id, req.articleId, 'generation', prepared.route.provider);
      const next: V3VisualPlan = {
        ...latest,
        articleUpdatedAt: article.updatedAt,
        markdownHash: manuscriptHash(article),
        covers: {
          ...latest.covers,
          coverFraming: prepared.framing,
          coverType: result.output.coverType,
          articlePromise: result.output.articlePromise,
          coverHeadline: result.output.coverHeadline,
          coverSubline: result.output.coverSubline,
          coverLabel: result.output.coverLabel,
          wideLayoutPattern: result.output.wideLayoutPattern,
          visualConcept: result.output.visualConcept,
          visualSubject: result.output.visualSubject,
          composition: result.output.composition,
          colorMaterial: result.output.colorMaterial,
          cropKeep: result.output.cropKeep,
          factualConstraints: result.output.factualConstraints,
          widePrompt: result.renderPrompt,
          coverPlanVersion: result.plannerAsset.promptVersion,
          coverPlanHash: result.plannerAsset.promptSha256,
          coverPlannedAt: nowIso(),
        },
        revision: latest.revision + 1,
        updatedAt: nowIso(),
      };
      await this.putStored(next);
      return this.buildView(req.account_id, writer, article, next);
    });
  }

  private async runGenerateSlot(
    req: ReturnType<(typeof v3VisualCommands)['v3/visuals/generateSlot']['parse']>,
    signal: AbortSignal,
  ): Promise<V3VisualView> {
    const prepared = await this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const route = await imageRoute(writer);
      if (!route) throw Error('图片供应商未配置，请在设置中选择模型并配置凭据');
      await this.checkAccess(req.account_id,req.articleId,'image',route.providerId);
      const article = writer.getArticle(req.articleId);
      const current = await this.ensurePlan(req.account_id, article);
      if (current.revision !== req.revision) throw conflict();
      const slot = current.slots.find((s) => s.slotId === req.slotId)!;
      const prompt = (req.prompt ?? slot.prompt).trim() || slot.scene || slot.title;
      assertBusinessData(prompt);
      checkPositions(current,article);
      if (slot.mode !== 'ai-infographic' || slot.status === 'skipped') throw Error('仅可生成未跳过的 AI 配图');
      if (article.bodyImageIds.length >= 10 && !slot.imageId) throw Error('稿件已达正文图数量上限');
      return { writer, article, slot, prompt, route };
    });

    let generated: ImageRecord;
    try {
      generated = await prepared.writer.generateSingleImage({
        articleId: req.articleId,
        kind: 'body',
        prompt: prepared.prompt,
        providerId: prepared.route.providerId,
        signal,
      });
    } catch (error) {
      if (error instanceof LocalImageError) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      throw new WewriteServiceError(
        'slot-image-generate-failed',
        `配图生成失败：${msg}。可在「模型与设置 → 图片供应商」配置生图 Key，或直接点击「上传本地图片」。`,
      );
    }

    return this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      await this.checkAccess(req.account_id, req.articleId, 'image', prepared.route.providerId);
      const writer = await this.access.writer(req.account_id);
      let article = writer.getArticle(req.articleId);
      const latest = await this.ensurePlan(req.account_id, article);
      if (latest.revision !== req.revision) throw conflict();
      const slot = latest.slots.find((s) => s.slotId === req.slotId)!;
      const nextBodyIds = [
        ...article.bodyImageIds.filter((id) => id !== slot.imageId && id !== generated.id),
        generated.id,
      ].slice(-10);
      if (article.updatedAt !== prepared.article.updatedAt) throw conflict();
      let nextMarkdown: string | undefined;
      let insertedInMarkdown = false;
      let placementState: 'anchored' | 'needs-confirmation' = 'anchored';
      try {
        if (slot.insertAfterIndex) {
          nextMarkdown = insertImageAfterParagraph(article.markdown, slot.insertAfterIndex, slot.caption || slot.title, generated.id, slot.imageId).markdown;
        } else {
          nextMarkdown = upsertSlotImageInMarkdown(article.markdown, slot.insertAfter, slot.caption || slot.title, generated.id, slot.imageId);
        }
        insertedInMarkdown = true;
      } catch {
        // Decouple generation success from insertion success: NEVER discard a generated image!
        nextMarkdown = undefined;
        insertedInMarkdown = false;
        placementState = 'needs-confirmation';
      }
      article = await writer.replaceArticleImages(article.id, {
        bodyImageIds: nextBodyIds,
        expectedUpdatedAt: article.updatedAt,
        markdown: nextMarkdown,
      });
      const slots = latest.slots.map((s) =>
        s.slotId === req.slotId
          ? {
              ...s,
              prompt: prepared.prompt,
              status: 'ready' as const,
              imageId: generated.id,
              insertedInMarkdown,
              placementState,
            }
          : s,
      );
      const next: V3VisualPlan = {
        ...latest,
        markdownHash: manuscriptHash(article),
        articleUpdatedAt: article.updatedAt,
        slots,
        revision: latest.revision + 1,
        updatedAt: nowIso(),
      };
      await this.putStored(next);
      return this.buildView(req.account_id, writer, article, next);
    });
  }

  private async runGenerateCover(
    req: ReturnType<(typeof v3VisualCommands)['v3/visuals/generateCover']['parse']>,
    signal: AbortSignal,
  ): Promise<V3VisualView> {
    if (req.variant === 'both') {
      const first = await this.runGenerateCover({...req,variant:'wide'},signal);
      return this.runGenerateCover({...req,variant:'square',prompt:undefined,revision:first.plan.revision},signal);
    }
    const variant = req.variant;
    const prepared = await this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      const writer = await this.access.writer(req.account_id);
      const route = await imageRoute(writer);
      if (!route) throw Error('图片供应商未配置');
      await this.checkAccess(req.account_id,req.articleId,'image',route.providerId);
      const article = writer.getArticle(req.articleId);
      const plan = await this.ensurePlan(req.account_id,article);
      if (plan.revision !== req.revision) throw conflict();
      const nextFraming: V3CoverFraming = req.coverFraming ?? plan.covers.coverFraming ?? 'wide';
      const nextHeadline = req.coverHeadline ?? plan.covers.coverHeadline ?? suggestCoverHeadline(article.title);
      const nextSubline = req.coverSubline ?? plan.covers.coverSubline ?? '';
      const nextLabel = req.coverLabel ?? plan.covers.coverLabel ?? '';
      const nextCoverType = req.coverType ?? plan.covers.coverType ?? inferCoverType(article.title, article.markdown);
      const prompt =
        req.prompt?.trim() ||
        (variant === 'wide'
          ? buildEditorialCoverPrompt({
              title: article.title,
              headline: nextHeadline,
              subline: nextSubline,
              label: nextLabel,
              coverType: nextCoverType,
              framing: nextFraming,
              wideLayoutPattern: plan.covers.wideLayoutPattern,
              visualConcept: plan.covers.visualConcept,
              visualSubject: plan.covers.visualSubject,
              composition: plan.covers.composition,
              colorMaterial: plan.covers.colorMaterial,
              factualConstraints: plan.covers.factualConstraints,
            })
          : plan.covers.squarePrompt);
      assertBusinessData(prompt);
      return { writer, article, route, prompt, nextFraming, nextHeadline, nextSubline, nextLabel, nextCoverType };
    });
    // Pass explicit sizingPrompt ('21:9 2K') so Youchuang Sunburst outputs true 21:9 even if prompt text mentions 1:1.
    const record = await prepared.writer.generateSingleImage({articleId:req.articleId,kind:'cover',prompt:prepared.prompt,
      providerId:prepared.route.providerId, size:variant === 'wide' ? '1536x1024' : '1024x1024',
      sizingPrompt:variant === 'wide' ? '21:9 2K' : '1:1',signal});
    return this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
      await this.checkAccess(req.account_id,req.articleId,'image',prepared.route.providerId);
      const article = prepared.writer.getArticle(req.articleId);
      const latest = await this.ensurePlan(req.account_id,article);
      if (latest.revision !== req.revision || article.updatedAt !== prepared.article.updatedAt) throw conflict();
      const covers = {
        ...latest.covers,
        [variant === 'wide' ? 'widePrompt' : 'squarePrompt']: prepared.prompt,
        ...(variant === 'wide'
          ? {
              coverFraming: prepared.nextFraming,
              coverHeadline: prepared.nextHeadline,
              coverSubline: prepared.nextSubline,
              coverLabel: prepared.nextLabel,
              coverType: prepared.nextCoverType,
              renderedSnapshot: {
                headline: prepared.nextHeadline,
                subline: prepared.nextSubline,
                label: prepared.nextLabel,
                coverType: prepared.nextCoverType,
                framing: prepared.nextFraming,
                renderedAt: nowIso(),
              },
            }
          : {}),
      };
      return this.bindCover(req.account_id,prepared.writer,article,{...latest,covers},record,variant);
    });
  }

  async packageAssets(account: string, article: ArticleDetail) {
    const plan = await this.getStored(account,article.id);
    const covers: {filename:string; mime:string; base64:string}[] = [];
    const missing: string[] = [];
    const writer = await this.access.writer(account);
    for (const [label,id] of [['wide',article.coverImageId],['square',plan?.covers.shareMode === 'sync-crop' && plan.covers.cropFromId !== article.coverImageId ? undefined : plan?.covers.shareImageId]] as const) {
      const image = id && writer.readImageRecord(id);
      if (image && image.articleId === article.id && image.kind === 'cover' && image.base64) {
        const file = label === 'wide' ? await publication(writer,image,true,plan?.covers.cropX,plan?.covers.cropY) : image;
        const {mime,width,height} = await decodeDocument('raster',Buffer.from(file.base64,'base64'));
        if (['image/png','image/jpeg'].includes(mime) && (label === 'wide' ? width === 900 && height === 383 : width === height)) {
          covers.push({filename:'cover-'+label+'.'+extFromMime(mime),mime,base64:file.base64});
          continue;
        }
      }
      missing.push(label === 'wide' ? '2.35:1 宽封面' : '1:1 分享方图');
    }
    for (const slot of plan?.slots ?? []) {
      if (!slot.imageId || !article.markdown.includes('('+slot.imageId+')'))
        missing.push('图 '+slot.order+' · '+slot.title + (slot.status === 'skipped' ? '（暂跳过）' : ''));
    }
    return {covers,missing};
  }

  async wechatCover(account: string, article: ArticleDetail) {
    const covers = (await this.getStored(account, article.id))?.covers;
    return { id:article.coverImageId ?? '', mode:covers?.shareMode ?? 'sync-crop',
      x:covers?.cropX ?? 50, y:covers?.cropY ?? 50, squareId:covers?.shareImageId ?? '' };
  }

  async close() {
    await (await this.domain)?.close();
  }
}

export function createManualImageId(): string {
  return `img_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
}
