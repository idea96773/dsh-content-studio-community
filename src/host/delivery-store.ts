import { isAvailableLayoutTheme } from '../shared/layout-theme';
import { articleLayout, type AppliedLayout } from '../shared/article-layout';
import { renderHealth } from '../render/render-health';
import type { ManuscriptHistory } from '../shared/manuscript-history';
import type { CheckExportImages } from './library-article-preview';
import type { ArticleImageAsset } from '../shared/article-images';
import { imagePackage, publicationBody } from './article-images';
import { convertArticle, type ConvertInput } from '../render/convert';
import { randomUUID, createHash } from 'node:crypto';
import type { ArticleDetail, ArticleListItem } from '../shared/contract';
import {
  allowsOriginalLink, draftFields, deliveryCommands, deliveryRecord, type DeliveryList, type DeliveryMethod,
  type DeliveryRecord, type DeliveryView, type DeliveryDraft, type ReviewState, type Platform,
  type PendingOutputRequest, type PendingLayoutOutput, type PendingOutputReceipt,
} from '../shared/delivery';
import { checkReview, deriveFields, exportDraft, hash, qualityFindings, rewriteInstructions, sourceVersion } from './delivery-content';
import { WewriteServiceError } from './service-errors';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import { accountPerformance, articleComparison } from './delivery-performance';
import { MedicalEvidence, type EvidenceAccess, type EvidencePurpose } from './medical-evidence';
import type { EvidenceState } from '../shared/medical-evidence';
import { manuscriptReferences } from '../shared/manuscript-import';

export const deliverySpec = {
  name: 'dsh_studio_delivery', version: 1, tables: { articles: { valueSchema: deliveryRecord } },
} as const;
export interface ArticleReader extends Partial<Pick<import('./service').WeWriteService,'readImageRecord'|'wechatVariant'>> {
  readonly settings?: {llmDefault: {provider?: string}};
  applyLayout?(id:string, version:string, revision:number, options:Pick<AppliedLayout,'theme'|'fontSize'|'lineHeight'>): Promise<AppliedLayout>;
  sealArticle?(id: string,expectedUpdatedAt: string,signedVersion?:string): Promise<void>;
  articleHistory?(id:string): Pick<ManuscriptHistory,'current'>;
  listArticles(): ArticleListItem[];
  getArticle(id: string): ArticleDetail;
  rewriteText?(input: {text: string; title: string; instruction: string}): Promise<{text: string}>;
}
export type DeliveryAccess = (id: string, purpose?: 'local' | 'deliver' | 'visual' | 'image' | 'model', provider?: string) => Promise<boolean>;
function project(record: DeliveryRecord, article: ArticleDetail, reviewState: ReviewState, evidenceStates: EvidenceState[]): DeliveryView {
  const { id, title, markdown, theme, digest } = article;
  const version = sourceVersion(article);
  const { mutation: _mutation, ...data } = record;
  const layout = articleLayout(article);
  const matches = (row: {sourceVersion:string;layoutRevision?:number}) => row.sourceVersion === version && row.layoutRevision === layout.revision;
  const matchesSignoff = (entry:{sourceVersion:string;layoutRevision?:number;signedAt?:string}) =>
    matches(entry) && !!entry.signedAt && entry.signedAt===record.reviews.at(-1)?.signedAt;
  return { ...data, layout, statusSummary:{versionNumber:article.versionNumber ?? 1,localProof:true,reviewState,
    appliedLayout:layout.revision>0,layoutRevision:layout.revision,localOutputCurrent:reviewState==='approved' && (
      !!record.outputs?.some(matchesSignoff) || record.editions.some(row=>row.platform==='wechat' && !!row.artifactHash && matchesSignoff(row))),
    platformReceipt:article.platformReceipt && matches(article.platformReceipt) && article.wechatMediaId===article.platformReceipt.mediaId
      ? 'draft-received' : article.wechatMediaId ? 'historical' : 'unverified',verifiedEvidenceCount:evidenceStates.filter(s=>s.state==='verified').length},
    ...(record.evidence ? {evidenceStates} : {}), sourceVersion: version, article: { id, title, markdown, theme, digest }, reviewState,
    approved: reviewState === 'approved', findings: qualityFindings(article) };
}
function getDraft(record: DeliveryRecord, platform: Platform, version: string) {
  const draft = record.drafts.find(d => d.platform === platform);
  if (!draft || draft.sourceVersion !== version) throw Error('请从当前已签核母稿重新生成平台稿');
  return draft;
}
function replaceDraft(record: DeliveryRecord, draft: DeliveryDraft) {
  record.drafts = [...record.drafts.filter(d => d.platform !== draft.platform), draft];
}
export class DeliveryStore {
  private handle?: Promise<StorageDomainHandle>;
  private closed=false;
  private readonly pending = new Map<string,Promise<DeliveryView>>();
  constructor(private readonly domains: StorageDomainService,
    private readonly renderArticle: (account: string, id: string, input: ConvertInput, checkImages?: CheckExportImages) => Promise<{html: string; missingImages?: number; imageAssets?: ArticleImageAsset[]}> =
      async (_account, _id, input) => ({html: convertArticle(input)}),
    private readonly evidenceAccess?: EvidenceAccess,
    private readonly coverPackage?: (account:string, article:ArticleDetail) => Promise<{covers:import('../shared/article-images').ImageFile[];missing:string[]}>) {}
  private evidence(record: DeliveryRecord, article: ArticleDetail) {
    return new MedicalEvidence(this.evidenceAccess,article,sourceVersion(article),record);
  }
  async checkEvidenceUse(account: string, article: ArticleDetail, purpose: EvidencePurpose, provider?: string) {
    const record = await this.read(account,article.id);
    if (!record.evidence) return;
    const evidence = this.evidence(record,article);
    const states = await evidence.states(purpose,provider);
    if (await evidence.reviewState(states) !== 'approved') throw Error('医学证据、签核或来源授权已变化，请重新核对');
  }
  async checkDraftEvidenceUse(account: string, article: ArticleDetail, purpose: EvidencePurpose, provider?: string) {
    const record = await this.read(account,article.id);
    return this.evidence(record,article).draftStates(purpose,provider);
  }
  private async recheckSignedOutput(record: DeliveryRecord, article: ArticleDetail, service: ArticleReader,
    access: DeliveryAccess, useImages: boolean, expectedLayoutRevision?: number) {
    const current = await this.read(record.account_id,article.id);
    const head = service.getArticle(article.id);
    if (current.revision !== record.revision || sourceVersion(head) !== sourceVersion(article) ||
      (expectedLayoutRevision !== undefined && articleLayout(head).revision !== expectedLayoutRevision))
      throw Error('母稿、交付记录或排版已变化，请重新核对');
    if (!await access(article.id,'deliver')) throw Error('来源引用授权已变化，请重新核对');
    const evidence = this.evidence(current,head);
    if (await evidence.reviewState(await evidence.states('deliver')) !== 'approved') throw Error('签核或来源授权已变化，请重新核对');
    if (useImages) {
      if (!await access(article.id,'visual')) throw Error('本稿配图缺少视觉使用授权');
      await evidence.draftStates('visual');
    }
  }
  private async pendingMaterial(req: Omit<PendingOutputRequest,'format'>, service: ArticleReader, access: DeliveryAccess, renderedImages = false) {
    const {account_id,articleId} = req;
    if (!await access(articleId,'local') || !await access(articleId,'deliver'))
      throw new WewriteServiceError('source-rights-required','来源本地或引用授权已变化，请重新核对。');
    const record = await this.read(account_id,articleId);
    const article = service.getArticle(articleId);
    const layout = articleLayout(article);
    if (layout.revision > 0 && !isAvailableLayoutTheme(layout.theme))
      throw Error('当前版本不含原排版主题。请使用原版交付，或明确选择新主题并应用排版。');
    if (sourceVersion(article) !== req.sourceVersion || layout.revision !== req.expectedLayoutRevision)
      throw new WewriteServiceError('layout-version-conflict','请重新读取当前母稿并应用排版。');
    if (!article.title.trim() || !article.markdown.trim()) throw Error('母稿仍缺少标题或正文');
    const evidence = this.evidence(record,article);
    const evidenceStates = await evidence.draftStates('deliver');
    const checkVisual = async () => {
      if (!await access(articleId,'visual')) throw new WewriteServiceError('visual-rights-required','配图缺少视觉使用授权。');
      await evidence.draftStates('visual');
    };
    if (renderedImages || article.bodyImageIds?.length || manuscriptReferences(article.markdown).references.size)
      await checkVisual();
    return {record,article,layout,evidenceStates,checkVisual};
  }
  async pendingOutput(req: PendingOutputRequest, service: ArticleReader, access: DeliveryAccess, signal?: AbortSignal): Promise<PendingLayoutOutput> {
    signal?.throwIfAborted();
    const {account_id, articleId, format} = req;
    const {record,article,layout,checkVisual} = await this.pendingMaterial(req,service,access);
    if (!layout.revision) throw new WewriteServiceError('layout-version-conflict','请先对当前母稿应用排版。');
    const rendered = await this.renderArticle(account_id,articleId,{...article,...layout},async ({resolved,missing}) => {
      if (resolved || missing) await checkVisual();
    });
    const imageAssets = rendered.imageAssets ?? [];
    const resolved = imageAssets.filter(asset => asset.resolved);
    const missingImages = rendered.missingImages ?? 0;
    if (imageAssets.some(asset => asset.visualAllowed === false)) throw Error('本稿配图缺少视觉使用授权');
    // Failed binary reads may leave an empty img element. Keep its place visible in the review copy.
    const html = rendered.html.replace(/<img\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, tag =>
      /\ssrc="/i.test(tag) ? tag : '<span>［图片待补全］</span>') +
      (missingImages ? '<p>待外审稿有 ' + missingImages + ' 处配图待补全。</p>' : '');
    const metrics = renderHealth(html);
    if (metrics.externalImageCount || metrics.lintErrors.length) throw Error('请核对配图快照及 HTML 体检后再生成待外审稿');
    if (metrics.base64ImageCount !== resolved.length || missingImages !== imageAssets.length - resolved.length)
      throw Error('配图与排版清单不一致，请刷新后再生成待外审稿');
    imagePackage(html,resolved);
    const artifactHash = createHash('sha256').update(html).digest('hex');
    const head = await this.pendingMaterial(req,service,access,imageAssets.length > 0);
    if (head.record.revision !== record.revision) throw Error('交付记录已更新，请刷新后重新核对');
    signal?.throwIfAborted();
    const result: PendingLayoutOutput = {mode:'pending-external-review',html,metrics,sourceVersion:req.sourceVersion,
      layoutRevision:layout.revision,artifactHash,imageAssets,missingImages,findings:qualityFindings(article),evidenceStates:head.evidenceStates};
    if (format === 'preview') return result;
    const evidenceRevision = head.record.evidence?.revision;
    const existing = head.record.pendingOutputs ?? [];
    const prior = existing.find(row => row.format === format && row.sourceVersion === req.sourceVersion &&
      row.layoutRevision === layout.revision && row.artifactHash === artifactHash && row.evidenceRevision === evidenceRevision);
    if (prior) return {...result,receipt:prior};
    const receipt: PendingOutputReceipt = {mode:result.mode,format,sourceVersion:req.sourceVersion,
      layoutRevision:layout.revision,artifactHash,imageSha256:resolved.map(asset=>asset.sha256!),missingImages,
      ...(evidenceRevision === undefined ? {} : {evidenceRevision}),createdAt:new Date().toISOString()};
    head.record.pendingOutputs = [...existing,receipt];
    head.record.revision++;
    await (await this.table()).put(account_id+'.'+articleId,deliveryRecord.parse(head.record));
    return {...result,receipt};
  }
  private async table() {
    if(this.closed)throw Error('交付服务已关闭');
    if (!this.handle) {
      this.handle = this.domains.open(deliverySpec);
      void this.handle.catch(() => { this.handle = undefined; });
    }
    return (await this.handle).table('articles');
  }
  async withSignedVersions(account: string, article: ArticleDetail, history: ManuscriptHistory): Promise<ManuscriptHistory> {
    const id = article.id;
    const review = await this.read(account,id);
    const decisions = new Map(review.reviews.map(row => [row.sourceVersion,row.decision]));
    const evidence = this.evidence(review,article);
    const approved = await evidence.reviewState(await evidence.states()) === 'approved';
    return {...history,versions:history.versions.map(v => ({...v,
      signed: v.number === history.current ? approved : decisions.get(v.signedVersion ?? '') === 'approved',
    }))};
  }
  private async read(account: string, articleId: string) {
    const saved = (await this.table()).get(account + '.' + articleId);
    const record = deliveryRecord.parse(saved ?? { account_id: account, articleId, revision: 0,
      reviews: [], drafts: [], editions: [], feedback: [], mutation: '' });
    if (record.account_id !== account || record.articleId !== articleId) throw Error('交付记录与工作账号不匹配');
    return record;
  }
  async rewrite(raw:unknown, signal:AbortSignal | undefined,
    scope:<T>(fn:(service:ArticleReader,access:DeliveryAccess)=>Promise<T>)=>Promise<T>):Promise<DeliveryView> {
    const input=deliveryCommands['delivery/rewrite'].parse(raw);
    const key=hash(['delivery/rewrite',input]);
    const started=await scope(async (service,access)=>{
      signal?.throwIfAborted();
      const provider=service.settings?.llmDefault.provider;
      if(!await access(input.articleId,'model',provider))throw Error('来源许可或任务书版本已变化，请重新核对');
      const record=await this.read(input.account_id,input.articleId);
      const article=service.getArticle(input.articleId),version=sourceVersion(article);
      if(version!==input.sourceVersion)throw Error('母稿已更新，请重新读取并核对');
      const evidence=this.evidence(record,article), states=await evidence.states('model',provider);
      const reviewed=await evidence.reviewState(states);
      if(reviewed!=='approved')throw Error('当前母稿尚未通过人工签核或来源缺少模型授权');
      if(record.mutation===key)return {existing:project(record,article,reviewed,states)} as const;
      if(record.revision!==input.revision)throw Error('交付记录已更新，请刷新后重新核对');
      const fields=deriveFields(article,input.platform);
      if(fields.body.length>8000)throw Error('当前文本改写每次支持 8000 字，请使用本地整理并保留全文');
      if(!service.rewriteText)throw Error('当前宿主未提供文本改写');
      if(provider!==service.settings?.llmDefault.provider)throw Error('模型配置已变化，请重新核对授权');
      const existing=this.pending.get(key);
      if(existing)return {work:existing} as const;
      // Start the request under the account lock, release it while the provider runs,
      // then recheck the same recipient and current manuscript before saving any result.
      const work=service.rewriteText({text:fields.body,title:fields.title,
        instruction:rewriteInstructions[input.platform]+'忠于母稿，不添加新事实、疗效承诺或原文之外的案例，只输出完整正文。'})
        .then(({text})=>{
          signal?.throwIfAborted();
          return scope(async (writer,allowed)=>await this.call('delivery/rewrite',raw,writer,allowed,signal,text,provider) as DeliveryView);
        }).finally(()=>this.pending.delete(key));
      this.pending.set(key,work);
      return {work} as const;
    });
    return started.existing ?? started.work;
  }
  // The account registry serializes calls with account changes and validates the named scope.
  async call(method: DeliveryMethod, raw: unknown, service: ArticleReader, access: DeliveryAccess, signal?: AbortSignal, candidateText?:string, provider?:string) {
    if(method==='delivery/rewrite' && candidateText===undefined)return this.rewrite(raw,signal,fn=>fn(service,access));
    const input = deliveryCommands[method].parse(raw);
    if (method === 'delivery/pendingImages') {
      const req = deliveryCommands[method].parse(raw);
      const proof = await this.pendingOutput({...req,format:'preview'},service,access,signal);
      const resolved = proof.imageAssets.filter(a => a.resolved);
      const body = imagePackage(proof.html,resolved);
      for (const [index,file] of body.entries()) {
        const published = await publicationBody(req.articleId,resolved[index].ref,file.base64,service,signal);
        file.mime = published.mime;
        file.base64 = published.base64;
        file.filename = file.filename.replace(/\.[^.]+$/,published.mime === 'image/jpeg' ? '.jpg' : '.png');
      }
      const {article} = await this.pendingMaterial(req,service,access,true);
      const extras = await this.coverPackage?.(req.account_id,article);
      const missing = [...proof.imageAssets.filter(a => !a.resolved).map(a => a.ref), ...(extras?.missing ?? [])];
      return {files:[...body,...(extras?.covers ?? [])],missing};
    }
    if (method === 'delivery/pendingOutput')
      return this.pendingOutput(deliveryCommands[method].parse(raw),service,access,signal);
    if (method === 'delivery/applyLayout') {
      const req = deliveryCommands[method].parse(raw);
      if (req.mode === 'pending-external-review') {
        await this.pendingMaterial(req,service,access);
        signal?.throwIfAborted();
        if (!service.applyLayout) throw Error('缺少本篇排版使用权限');
        return service.applyLayout(req.articleId,req.sourceVersion,req.expectedLayoutRevision,req.options);
      }
    }
    if (method === 'delivery/performance') {
      const query = deliveryCommands[method].parse(raw);
      const records: DeliveryRecord[] = [];
      for (const article of service.listArticles()) {
        signal?.throwIfAborted();
        if (!await access(article.id,'deliver')) continue;
        const record = await this.read(query.account_id,article.id);
        if (record.feedback.length) records.push(record);
      }
      return accountPerformance(records,query.platform,query.days,query.window);
    }
    if (method === 'delivery/performanceCompare') {
      const query = deliveryCommands[method].parse(raw);
      if (!await access(query.articleId,'deliver')) throw Error('缺少该稿件的交付数据权限');
      const article = service.getArticle(query.articleId);
      const record = await this.read(query.account_id, article.id);
      return articleComparison(record, {id: article.id, title: article.title}, query.days);
    }
    if (method === 'delivery/list') {
      const { account_id, purpose } = deliveryCommands[method].parse(raw);
      const items: DeliveryList['items'] = [];
      for (const row of service.listArticles()) {
        const visualCatalog = purpose === 'visual';
        const authorized = await access(row.id, purpose ?? 'deliver');
        const readable = visualCatalog ? await access(row.id, 'local') :
          authorized || (!purpose && await access(row.id, 'local'));
        if (!readable) {
          items.push({ id: row.id, title: '来源需复核', approved: false, sourceVersion: '', reviewState: 'blocked' });
          continue;
        }
        const article = service.getArticle(row.id);
        const version = sourceVersion(article);
        const evidence = this.evidence(await this.read(account_id, row.id),article);
        const reviewState = await evidence.reviewState(await evidence.states(visualCatalog ? 'local' : purpose ?? 'local'));
        const item: DeliveryList['items'][number] = { id:row.id, title:article.title, sourceVersion:version,versionNumber:service.articleHistory?.(article.id).current ?? 1,
          layoutRevision:articleLayout(article).revision, reviewState, approved:reviewState === 'approved' };
        if (visualCatalog) {
          item.visualAllowed = authorized && !(await evidence.evaluate('visual')).sourceIssue;
          if (!item.visualAllowed) {
            const deliverable = await access(row.id,'deliver') && !(await evidence.evaluate('deliver')).sourceIssue;
            item.visualRestriction = deliverable ? 'visual' : 'source';
          }
        }
        items.push(item);
      }
      return { items } satisfies DeliveryList;
    }
    if (!('articleId' in input)) throw Error('请选择母稿');
    const purpose = (method === 'delivery/visualPreview' || method === 'delivery/applyLayout') ? 'visual' : method === 'delivery/read' ? deliveryCommands[method].parse(raw).purpose : method === 'delivery/rewrite' ? 'model' : 'deliver';
    const assertAccess = async () => {
      const allowed = provider ? await access(input.articleId,purpose ?? 'deliver',provider) : await access(input.articleId,purpose ?? 'deliver');
      const localReview = (method === 'delivery/read' && !purpose) || method === 'delivery/saveEvidence' || method === 'delivery/review';
      if (!allowed && !(localReview && await access(input.articleId,'local'))) throw Error('来源许可或任务书版本已变化，请返回选题和任务书重新核对');
    };
    await assertAccess();
    const record = await this.read(input.account_id, input.articleId);
    const article = {...service.getArticle(input.articleId),versionNumber:service.articleHistory?.(input.articleId).current ?? 1};
    const evidence = this.evidence(record,article);
    const local = method === 'delivery/review' || method === 'delivery/saveEvidence' || method === 'delivery/feedback' || method === 'delivery/importFeedback';
    const {states,sourceIssue} = await evidence.evaluate(local ? 'local' : purpose ?? 'local',provider);
    if (method === 'delivery/read' && purpose === 'visual' && sourceIssue)
      throw Error('所引用资料暂不可用于视觉制作。' + sourceIssue.reason);
    const reviewed = await evidence.reviewState(states);
    if (method === 'delivery/read') {
      const view = project(record, article,reviewed,states);
      view.statusSummary!.requiresMedicalEvidence = await evidence.required();
      return view;
    }
    if (method === 'delivery/applyLayout') {
      const change=deliveryCommands[method].parse(raw);
      if (!service.applyLayout) throw Error('缺少本篇排版使用权限');
      if (sourceIssue) throw Error(sourceIssue.reason);
      return service.applyLayout(article.id,change.sourceVersion,change.expectedLayoutRevision,change.options);
    }
    if (method === 'delivery/layoutOutput') {
      const req=deliveryCommands[method].parse(raw);
      const layout=articleLayout(article);
      if (req.sourceVersion!==sourceVersion(article) || layout.revision!==req.expectedLayoutRevision || !layout.revision)
        throw new WewriteServiceError('layout-version-conflict','请重新核对母稿并应用正式排版方案');
      if (reviewed!=='approved') throw new WewriteServiceError('approval-required','正式排版交付前须完成人工签核');
      const checkVisual = async () => {
        if (!await access(article.id,'visual') || (await evidence.states('visual')).some(s=>s.state==='unavailable'))
          throw new WewriteServiceError('visual-rights-required','来源尚未授权用于视觉交付');
      };
      await checkVisual();
      const result=await this.renderArticle(input.account_id, article.id, {...article,...layout});
      if (result.missingImages) throw new WewriteServiceError('missing-images','请补全缺失配图后再交付');
      const metrics=renderHealth(result.html);
      if(metrics.externalImageCount) throw Error('正式交付需要可核验的图片快照，请先导入获准使用的图片');
      if(metrics.lintErrors.length) throw Error('排版体检未通过，请修正图片或 HTML');
      await this.recheckSignedOutput(record,article,service,access,true,layout.revision);
      const artifactHash=createHash('sha256').update(result.html).digest('hex');
      const existing=record.outputs ?? [];
      const signedAt=record.reviews.at(-1)!.signedAt;
      const imageSha256=(result.imageAssets ?? []).flatMap(asset=>asset.sha256 ? [asset.sha256] : []);
      if (!existing.some(r=>r.sourceVersion===req.sourceVersion && r.layoutRevision===layout.revision && r.artifactHash===artifactHash && r.signedAt===signedAt && r.format===req.format)){
        record.outputs=[...existing,{sourceVersion:req.sourceVersion,layoutRevision:layout.revision,artifactHash,imageSha256,signedAt,format:req.format,createdAt:new Date().toISOString()}];
        record.revision++;
        await (await this.table()).put(input.account_id+'.'+article.id,deliveryRecord.parse(record));
      }
      return {...result,metrics,sourceVersion:req.sourceVersion,layoutRevision:layout.revision,artifactHash,mode:'applied' as const};
    }
    if (method === 'delivery/exportImages') {
      const req = deliveryCommands[method].parse(raw);
      const layout = articleLayout(article);
      if (req.expectedLayoutRevision !== undefined && req.expectedLayoutRevision !== layout.revision)
        throw Error('正式排版版本已变化，请刷新后再导出配图。');
      if (req.sourceVersion !== sourceVersion(article) || reviewed !== 'approved') throw Error('母稿或签核版本已变化，请重新核对。');
      const authorize = async () => {
        if (!await access(article.id, 'visual') || await evidence.reviewState(await evidence.states('visual')) !== 'approved')
          throw Error('配图缺少视觉使用授权，请核对资料权限。');
      };
      await authorize();
      const proof = await this.renderArticle(input.account_id, article.id, {...article,...layout}, async ({missing}) => {
        if (missing) throw Error(missing + ' 处配图缺少本地快照。');
      });
      if (!proof.imageAssets || proof.missingImages) throw Error('当前配图清单不可用。');
      await this.recheckSignedOutput(record,article,service,access,true,layout.revision);
      const files = imagePackage(proof.html, proof.imageAssets);
      return { sourceVersion: req.sourceVersion, layoutRevision: layout.revision, files,
        assets: proof.imageAssets.map(({ref,sha256}) => ({ref,sha256})) };
    }
    if (method === 'delivery/visualPreview') {
      const layout = deliveryCommands[method].parse(raw);
      const version = sourceVersion(article);
      if (layout.sourceVersion !== version || reviewed !== 'approved') throw Error('母稿或签核版本已变化，请重新选择。');
      const result=await this.renderArticle(input.account_id, article.id, { ...article, theme: layout.theme, fontSize: layout.fontSize, lineHeight: layout.lineHeight });
      return {...result,metrics:renderHealth(result.html),sourceVersion:version,layoutRevision:articleLayout(article).revision,mode:'trial' as const};
    }
    if (!('revision' in input)) throw Error('缺少编辑版本');
    const version = sourceVersion(article);
    if (input.sourceVersion !== version) throw Error('母稿已更新，请重新读取并核对');
    const mutation = hash([method, input]);
    const retry = record.mutation === mutation;
    if (!retry && record.revision !== input.revision) throw Error('交付记录已更新，请刷新后重新核对');
    const now = new Date().toISOString();
    if (!local && reviewed !== 'approved') {
      throw Error('当前母稿尚未通过人工签核或缺少本次来源授权');
    }
    let file;
    switch (method) {
      case 'delivery/saveEvidence': {
        const {claims} = deliveryCommands[method].parse(raw);
        if (!await evidence.save(claims,now)) return project(record,article,reviewed,states);
        break;
      }
      case 'delivery/review': {
        const { fields } = deliveryCommands[method].parse(raw);
        await evidence.checkApproval(fields);
        checkReview(article, fields,!!record.evidence?.claims.length);
        if (!retry) {
          await service.sealArticle?.(article.id,article.updatedAt,version);
          record.reviews.push({ ...fields, ...(record.evidence ? {evidence:record.evidence} : {}), sourceVersion: version, signedAt: now });
          record.drafts = record.drafts.map(d => ({ ...d, reviewedAt: '', reviewedBy: '' }));
        }
        break;
      }
      case 'delivery/rewrite': {
        if (retry) break;
        const { platform } = deliveryCommands[method].parse(raw);
        const fields = draftFields.parse({ ...deriveFields(article,platform), body:candidateText });
        record.candidates = [...record.candidates.filter(c => c.platform !== platform),
          { ...fields, platform, id: randomUUID(), sourceVersion: version, createdAt: now }];
        break;
      }
      case 'delivery/adopt': {
        if (retry) break;
        const { platform, candidateId } = deliveryCommands[method].parse(raw);
        const candidate = record.candidates.find(c => c.id === candidateId && c.platform === platform && c.sourceVersion === version);
        if (!candidate) throw Error('候选版本已变化，请重新查看');
        const previous = record.drafts.find(d => d.platform === platform);
        replaceDraft(record, { ...draftFields.parse({ title: candidate.title, body: candidate.body, tags: candidate.tags, originalLink: candidate.originalLink }),
          platform, sourceVersion: version, revision: (previous?.revision ?? 0) + 1, reviewedAt: '', reviewedBy: '' });
        record.candidates = record.candidates.filter(c => c.id !== candidate.id);
        break;
      }
      case 'delivery/derive': {
        if (retry) break;
        const { platform } = deliveryCommands[method].parse(raw);
        const previous = record.drafts.find(d => d.platform === platform);
        replaceDraft(record, { ...deriveFields(article, platform), platform, sourceVersion: version,
          revision: (previous?.revision ?? 0) + 1, reviewedAt: '', reviewedBy: '' });
        break;
      }
      case 'delivery/saveDraft': {
        if (retry) break;
        const { platform, fields } = deliveryCommands[method].parse(raw);
        if (fields.originalLink && !allowsOriginalLink(platform)) throw Error('该平台不附加公众号原文链接');
        if (fields.originalLink && fields.body.includes(fields.originalLink)) throw Error('正文已有相同原文链接，请只保留一个位置');
        const draft = getDraft(record, platform, version);
        replaceDraft(record, { ...draft, ...fields, revision: draft.revision + 1, reviewedAt: '', reviewedBy: '' });
        break;
      }
      case 'delivery/approveDraft': {
        if (retry) break;
        const { platform, reviewer } = deliveryCommands[method].parse(raw);
        const draft = getDraft(record, platform, version);
        replaceDraft(record, { ...draft, reviewedAt: now, reviewedBy: reviewer });
        break;
      }
      case 'delivery/export': {
        const { platform, format, expectedLayoutRevision=0 } = deliveryCommands[method].parse(raw);
        if (format==='html' && articleLayout(article).revision!==expectedLayoutRevision) throw new WewriteServiceError('layout-version-conflict','排版已更新，请重新读取再导出');
        const draft = getDraft(record, platform, version);
        if (!draft.reviewedBy) throw Error('请先人工复核平台稿的最终文案与来源');
        let usesImages = false;
        const checkImages: CheckExportImages = async ({ resolved, missing }) => {
          if (missing) throw Error(missing + ' 处配图缺少本地快照，请补全后再导出 HTML。');
          if (resolved) {
            usesImages = true;
            if (!await access(article.id,'visual')) throw Error('本稿配图缺少视觉使用授权');
            await evidence.draftStates('visual');
          }
        };
        let imageSha256:string[]=[];
        file = await exportDraft(draft, format, article, async content => {
          const proof=await this.renderArticle(input.account_id, article.id, {...content,...articleLayout(article)}, checkImages);
          if (proof.missingImages) throw Error('配图缺少本地快照，请补全后再导出 HTML');
          imageSha256=(proof.imageAssets ?? []).flatMap(asset=>asset.sha256 ? [asset.sha256] : []);
          usesImages ||= !!proof.imageAssets?.length;
          return proof.html;
        });
        if (format==='html') {
          const health=renderHealth(file.content);
          if (health.externalImageCount || health.lintErrors.length) throw Error('请核对配图快照及 HTML 体检后再导出');
          usesImages ||= health.base64ImageCount > 0;
        }
        await this.recheckSignedOutput(record,article,service,access,usesImages,format === 'html' ? expectedLayoutRevision : undefined);
        const editionLayout = format === 'html' ? {imageSha256,signedAt:record.reviews.at(-1)!.signedAt,layoutRevision:articleLayout(article).revision,artifactHash:createHash('sha256').update(file.content).digest('hex')} : {};
        const evidenceRevision = record.evidence?.revision;
        if (!record.editions.some(e => e.platform === platform && e.draftRevision === draft.revision && e.evidenceRevision === evidenceRevision && e.artifactHash === editionLayout.artifactHash && e.layoutRevision === editionLayout.layoutRevision && e.signedAt === editionLayout.signedAt)) {
          record.editions.push({ id: randomUUID(), platform, title: draft.title, sourceVersion: version,
            draftRevision: draft.revision, ...editionLayout, ...(evidenceRevision ? {evidenceRevision} : {}), createdAt: now });
        }
        break;
      }
      case 'delivery/feedback':
      case 'delivery/importFeedback': {
        if (retry) break;
        const importing=method==='delivery/importFeedback';
        const rows=method==='delivery/feedback' ? [deliveryCommands[method].parse(raw).fields] : deliveryCommands[method].parse(raw).rows;
        const seen=new Set(record.feedback.map(row=>hash([row.sourceVersion,row.fields])));
        for(const [index,fields] of rows.entries()) {
          const prefix=importing ? '第 '+(index+2)+' 行：' : '';
          if (Date.parse(fields.observedAt) > Date.parse(now)) throw Error(prefix+'请填写已发生的发布时间与统计时间');
          const edition = record.editions.find(e => e.id === fields.editionId);
          if (fields.editionId && (!edition || fields.platform !== edition.platform)) throw Error(prefix+'所选交付版本与平台不匹配');
          const parent=edition?.sourceVersion ?? version;
          const key=hash([parent,fields]);
          if(importing && seen.has(key))continue;
          record.feedback.push({ id: randomUUID(), fields, title: edition?.title ?? article.title,
            sourceVersion: parent, recordedAt: now });
          seen.add(key);
        }
        break;
      }
    }
    await assertAccess();
    if (sourceVersion(service.getArticle(article.id)) !== version) throw Error('操作期间母稿已更新，请重新核对');
    if (!retry) {
      record.mutation = mutation;
      record.revision++;
      const table = await this.table();
      await table.put(input.account_id + '.' + article.id, deliveryRecord.parse(record));
    }
    const projectedStates = method === 'delivery/saveEvidence' ? await evidence.states() : states;
    const view = project(record, article,await evidence.reviewState(projectedStates),projectedStates);
    return file ? { ...file, view } : view;
  }
  async close() {
    this.closed=true;
    if (this.handle) await (await this.handle).close();
    this.handle = undefined;
  }
}
