import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { wechatDraftCommands, wechatDraftAttempt, type DraftAttempt, type WechatDraftMethod } from '../../shared/wechat-draft';
import type { PendingLayoutOutput, PendingOutputRequest } from '../../shared/delivery';
import { accountWechatRef, wechatTarget } from '../credential-registry';
import { publicationBody } from '../article-images';
import { hash } from '../delivery-content';
import { decodeDocument } from '../library-decoder';
import { unwrapCredential, type CredentialsService, type StorageDomainService } from '../platform';
import type { WeWriteService } from '../service';
import { createWeChatClient, WeChatApiError } from './client';
import { coverCrops, draftBody, wechatImageUrl } from './draft-artifact';
import { DIRECT_WECHAT_API_BASE } from './egress';

export const wechatDraftSpec = {name:'dsh_wechat_drafts',version:1,tables:{accounts:{valueSchema:z.string()},attempts:{valueSchema:wechatDraftAttempt}}} as const;
interface Scope {
  writer:WeWriteService;
  cover(id:string):Promise<{id:string;mode:string;x:number;y:number;squareId:string}>;
  proof(req:PendingOutputRequest):Promise<PendingLayoutOutput>;
  checkRights(id:string):Promise<void>;
}
type Client = ReturnType<typeof createWeChatClient>;
function platformHash(article:Record<string,unknown>) {
  return hash([article.title,article.digest ?? '',article.thumb_media_id,typeof article.content === 'string' ? article.content.trim().replaceAll('&amp;','&') : null]);
}
function matches(value:unknown,attempt:DraftAttempt) {
  if (!value || typeof value !== 'object' || !('news_item' in value)) return false;
  const items=value.news_item;
  return Array.isArray(items) && items.length===1 && items[0] && platformHash(items[0])===attempt.platformHash;
}
export class AccountWechatDrafts {
  private domain?: ReturnType<StorageDomainService['open']>;
  constructor(private readonly domains:StorageDomainService,private readonly credentials:CredentialsService,private readonly send?:typeof fetch) {}
  async close(){ await (await this.domain)?.close(); }
  async matchesReceipt(account:string,articleId:string,mediaId:string,cover:Awaited<ReturnType<Scope['cover']>>,legacyPushed:boolean){
    const db=await this.open();
    const appId=db.table('accounts').get(account);
    if(!appId)return legacyPushed;
    const saved=db.table('attempts').get(account+'.'+articleId+'.'+appId);
    if(!saved)return false;
    const attempt=wechatDraftAttempt.parse(saved);
    return attempt.state==='verified' && attempt.mediaId===mediaId && attempt.coverKey===hash(cover);
  }
  private open() {
    this.domain ??= this.domains.open(wechatDraftSpec).catch(error=>{this.domain=undefined;throw error;});
    return this.domain;
  }
  private async client(account:string,appId:string) {
    const secret=unwrapCredential(await this.credentials.resolve(accountWechatRef(account,appId),wechatTarget()));
    if (!secret) throw Error('请先为当前工作账号配置公众号 AppID 和 AppSecret');
    return createWeChatClient({fetchImpl:this.send,getSettings:()=>({apiBaseUrl:DIRECT_WECHAT_API_BASE,author:''}),getCredentials:()=>({appId,secret})});
  }
  async command(method:WechatDraftMethod, raw:unknown, scope:Scope, signal:AbortSignal) {
    const account=wechatDraftCommands[method].parse(raw).account_id;
    const db=await this.open();
    const bindings=db.table('accounts');
    if (method==='wechatDraft/configure') {
      const req=wechatDraftCommands[method].parse(raw);
      await this.credentials.set(accountWechatRef(account,req.appId), req.secret,wechatTarget());
      await bindings.put(account,req.appId);
      return {configured:true};
    }
    const appId=String(bindings.get(account) ?? '');
    const scoped=wechatDraftCommands[method].parse(raw);
    const article=scope.writer.getArticle(scoped.articleId);
    const cover=await scope.cover(article.id);
    const coverKey=hash(cover);
    const attempts=db.table('attempts');
    const key=account+'.'+article.id+'.'+appId;
    const saved=attempts.get(key);
    const prior=saved ? wechatDraftAttempt.parse(saved) : undefined;
    if (method==='wechatDraft/status') {
      const configured=!!appId && (await this.credentials.describe(accountWechatRef(account,appId))).configured;
      return {appId,configured,coverKey,independent:cover.mode==='independent',hasCover:!!cover.id,attempt:prior};
    }
    if (appId!==wechatDraftCommands[method].parse(raw).appId) throw Error('当前公众号绑定已变化，请刷新后核对目标账号');
    const save=async (a:DraftAttempt) => { await attempts.put(key,wechatDraftAttempt.parse(a)); };
    if (method==='wechatDraft/diagnose') return (await this.client(account,appId)).diagnose();
    if (method==='wechatDraft/confirmAbsent') {
      const confirmation=wechatDraftCommands[method].parse(raw);
      if (prior?.id!==confirmation.attemptId || prior.state!=='uncertain' || prior.mediaId) throw Error('本次记录不能标记为未创建');
      await save({...prior,state:'absent'});
      return {confirmed:true};
    }
    const verify=async (client:Client, a:DraftAttempt, mediaId:string) => {
      const reply=await client.getDraft(mediaId);
      if(!matches(reply,a)) throw Error('平台草稿与提交的标题、摘要、封面素材或正文不一致，请在后台核对；已停止再次创建');
      const [news]=reply.news_item as {cover_info?:{crop_percent_list?:Record<string,unknown>[]}}[];
      const crops=news.cover_info?.crop_percent_list;
      if (crops !== undefined && (!Array.isArray(crops) || a.crops.some(expected=>{
        const actual=crops.find(row=>row?.ratio===expected.ratio);
        return !actual || (['x1','y1','x2','y2'] as const).some(key=>actual[key]==null ||
          !Number.isFinite(Number(actual[key])) || Math.abs(Number(actual[key])-Number(expected[key]))>0.001);
      }))) throw Error('平台返回的封面裁切与提交坐标不符，请在公众号后台核对；未重新发送');
      const verified:DraftAttempt={...a,mediaId,state:'verified',cropReadback:crops?'matched':'not-returned'};
      await save(verified);
      await scope.writer.markDraftReceipt(article.id,verified);
      return verified;
    };
    await scope.checkRights(article.id);
    signal.throwIfAborted();
    if (method==='wechatDraft/reconcile') {
      const req=wechatDraftCommands[method].parse(raw);
      if (!prior || prior.id!==req.attemptId || prior.state==='rejected') throw Error('请刷新当前账号的草稿回执');
      const client=await this.client(account,appId);
      let id=prior.mediaId || req.mediaId;
      if (!id) {
        const list=await client.recentDrafts();
        const candidates=Array.isArray(list.item) ? list.item.filter(item=>matches(item?.content,prior)) : [];
        if (candidates.length!==1 || typeof candidates[0]?.media_id!=='string') throw Error('最近 20 条未查到唯一匹配，请在公众号后台核对并填写草稿 media_id；未重新发送');
        id=candidates[0].media_id as string;
      }
      return verify(client,prior,id);
    }
    const req=wechatDraftCommands[method].parse(raw);
    const same=prior && prior.sourceVersion===req.sourceVersion && prior.artifactHash===req.artifactHash &&
      prior.layoutRevision===req.expectedLayoutRevision && prior.coverKey===req.coverKey;
    if (prior && ['uncertain','created'].includes(prior.state)) throw Error('上次草稿结果待核对，请先读取平台记录');
    if (!cover.id || coverKey!==req.coverKey) throw Error('宽封面缺失或裁切已更新，请核对当前封面');
    const proof=await scope.proof({...req,format:'preview'});
    if (proof.artifactHash!==req.artifactHash) throw Error('排版预览指纹已变化，请重新核对');
    if (prior?.state==='verified' && same) {await scope.writer.markDraftReceipt(article.id,prior);return prior;}
    const rec=scope.writer.readImageRecord(cover.id);
    if (!rec || rec.articleId!==article.id || rec.kind!=='cover') throw Error('当前稿件缺少有效宽封面');
    const decoded=await decodeDocument(`wechat-wide:${cover.x}:${cover.y}`,Buffer.from(rec.base64,'base64'),signal);
    const buffer=Buffer.from(decoded.base64,'base64');
    const crops=coverCrops(decoded.width,decoded.height,cover.mode==='independent'?50:cover.x,cover.mode==='independent'?50:cover.y);
    if ([...article.title].length>32 || [...article.digest].length>120) throw Error('微信标题限 32 字，摘要限 120 字，请修改后再投递');
    const body=draftBody(proof);
    if ([...body.replace(new Map([...body.unique.keys()].map(k=>[k,'']))).trim()].length>=20000)
      throw Error('微信正文排版超过 2 万字符，请精简后重新应用');
    const urls=new Map<string,string>();
    const client=await this.client(account,appId);
    const uploads = new Map<string,{buffer:Buffer; mime:string}>();
    for (const [sha,image] of body.unique) {
      const published = await publicationBody(article.id,image.ref,image.buffer.toString('base64'),scope.writer,signal);
      uploads.set(sha,{buffer:Buffer.from(published.base64,'base64'),mime:published.mime});
    }
    for (const [sha,image] of uploads) {
      signal.throwIfAborted();
      urls.set(sha,wechatImageUrl(await client.uploadContentImage(image)));
    }
    const html=body.replace(urls);
    if ([...html].length>=20000 || Buffer.byteLength(html)>=1024*1024) throw Error('微信正文排版超过 2 万字符或 1 MB，请精简后重新应用');
    signal.throwIfAborted();
    const thumbMediaId=await client.uploadThumbMaterial({buffer,mime:decoded.mime});
    const final=await scope.proof({...req,format:'preview'});
    if (final.artifactHash!==proof.artifactHash || hash(await scope.cover(article.id))!==coverKey) throw Error('稿件或封面已变化，已停止创建草稿');
    signal.throwIfAborted();
    if (prior) await attempts.put(key+'.'+prior.id,prior);
    const a:DraftAttempt={id:randomUUID(),account_id:account,articleId:article.id,appId,sourceVersion:req.sourceVersion,
      layoutRevision:req.expectedLayoutRevision,artifactHash:req.artifactHash,coverKey,thumbMediaId,
      crops,images:proof.imageAssets.map(asset=>({ref:asset.ref,sha256:asset.sha256!})),
      platformHash:platformHash({title:article.title,digest:article.digest,content:html,thumb_media_id:thumbMediaId}),state:'uncertain',at:new Date().toISOString()};
    await save(a);
    let mediaId:string;
    try { mediaId=await client.addDraft({title:article.title,digest:article.digest,author:'',contentHtml:html,thumbMediaId,crops}); }
    catch(error) {
      if (error instanceof WeChatApiError && error.errcode>0) {
        await save({...a,state:'rejected'});
        throw Error(error.message+' '+(error.hint ?? ''));
      }
      throw Error('草稿创建结果不确定，请核对平台草稿。已停止重复投递。');
    }
    const created:DraftAttempt={...a,mediaId,state:'created'};
    await save(created);
    return verify(client,created,mediaId);
  }
}
