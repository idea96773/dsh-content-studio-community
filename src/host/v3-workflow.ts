import { createHash } from 'node:crypto';
import { v3Commands, v3DefaultPersona, v3Draft, v3Session, type V3Attempt, type V3Command, type V3Session, type V3SessionSummary } from '../shared/v3-workflow';
import { redactLogText } from '../shared/redaction';
import type { AccountLibrary } from './account-library';
import type { ArticlePurpose } from './writing-brief-runs';
import type { WeWriteService } from './service';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import { choices, methodAssets, selectedPack, usingPack } from './method-context';
import { maxMethodBytes, methodPack, packKey } from '../shared/method-pack';
import { assertBusinessData } from './credential-write-guard';

export const workflowDomain = {name:'dsh_studio_v3_workflow',version:1,tables:{
  sessions:{valueSchema:v3Session},personas:{valueSchema:v3DefaultPersona},drafts:{valueSchema:v3Draft},
}} as const;
interface Access {
  active(account:string):void;
  lock<T>(fn:()=>Promise<T>):Promise<T>;
  writer(account:string):Promise<WeWriteService>;
  audience(account:string):Promise<string>;
  library:AccountLibrary;
}
const now = () => new Date().toISOString();
const hash = (data:unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const key = (account:string, id:string) => account+'.'+id;
const articleKey = (sessionId:string) => 'art_v3_'+sessionId;
const conflict = () => Error('创作会话已变化，请重新读取后再操作');
const emptyVoice = {persona:'none' as const,revision:0};
type ModelAction = ReturnType<(typeof v3Commands)['v3/write']['parse']> | ReturnType<(typeof v3Commands)['v3/titles']['parse']>;

export class V3Workflow {
  private domain?:Promise<StorageDomainHandle>;
  private readonly inflight = new Set<string>();
  constructor(private readonly domains:StorageDomainService,private readonly access:Access){}
  private open(){
    this.domain ??= this.domains.open(workflowDomain).catch((error:unknown)=>{this.domain=undefined;throw error;});
    return this.domain;
  }
  private async get(account:string,id:string) {
    const raw=(await this.open()).table('sessions').get(key(account,id));
    return raw === undefined ? undefined : v3Session.parse(raw);
  }
  private async put(row:V3Session){
    await (await this.open()).table('sessions').put(key(row.account_id,row.sessionId),v3Session.parse(row));
  }
  private async voice(account:string){
    return v3DefaultPersona.parse((await this.open()).table('personas').get(account) ?? emptyVoice);
  }
  async withMethods<T>(account:string, run:()=>Promise<T>) {
    const pack = await this.access.lock(async()=>{
      this.access.active(account);
      return selectedPack((await this.voice(account)).methods);
    });
    return usingPack(pack, run);
  }
  private summary(row:ReturnType<typeof v3DefaultPersona.parse>) {
    const packs = choices(row.methods);
    const active = row.methods?.active ?? packKey(packs[0]);
    return {
      revision:row.revision, persona:row.persona,
      methods:{active,choices:packs.map(p=>({key:packKey(p),name:p.name})),
        voices:packs.find(p=>packKey(p)===active)?.voices.map(v=>v.name) ?? []},
    };
  }
  private async sources(row:V3Session,purpose:ArticlePurpose='local',provider?:string){
    const bundle=await this.access.library.resolveV3Materials(row.account_id,row.materials,purpose,provider);
    if(bundle.digest!==row.digest)throw Error('素材内容、版本或授权已变化，请重新准备素材');
    return bundle;
  }
  async allows(account:string,articleId:string,purpose:ArticlePurpose,provider?:string){
    if(!articleId.startsWith('art_v3_'))return true;
    const row=await this.get(account,articleId.slice('art_v3_'.length));
    if(!row || !row.attempts.some(a=>a.kind==='write'))return false;
    try {await this.sources(row,purpose,provider);return true;} catch {return false;}
  }
  private async view(row:V3Session){
    const bundle=await this.sources(row);
    return {...row, materials:row.materials, coverage:bundle.materials.map(({order,id,version,label,from,to,totalChars,contentHash})=>
      ({order,id,version,label,from,to,totalChars,contentHash})),totalChars:bundle.totalChars,
      brief:{topic:row.topic,targetCharacters:1600,sourceDigest:row.digest,writingMethod:row.attempts.findLast(attempt=>attempt.kind==='write')?.methodVersion ?? methodAssets().body.promptVersion}};
  }
  private async reconcile(row:V3Session){
    const last=row.attempts.at(-1);
    if(last?.status!=='running' || this.inflight.has(key(row.account_id,row.sessionId)))return;
    const writer=await this.access.writer(row.account_id);
    const articleId=articleKey(row.sessionId);
    if(last.kind==='write' && writer.listArticles().some(a=>a.id===articleId)){
      last.status='succeeded';row.articleId=articleId;
    }else{
      last.status='interrupted';last.error='上次请求已中断，服务商费用状态未知。重新生成需要再次明确操作。';
    }
    last.endedAt=now();row.updatedAt=last.endedAt;row.revision++;
    await this.put(row);
  }
  private parsePack(json:string) {
    try {
      const pack = methodPack.parse(JSON.parse(json.replace(/^\uFEFF/,'')));
      assertBusinessData(pack);
      return pack;
    } catch {
      throw Error('请使用已授权的纯文本 JSON 方法包，核对版本、必填字段及安全限制');
    }
  }
  async dispatch(method:V3Command,raw:unknown,signal:AbortSignal){
    if(method==='v3/prepare' || method==='v3/read'){
      const req=v3Commands[method].parse(raw);
      return this.withMethods(req.account_id,()=>this.edit(method,raw,signal));
    }
    if(method==='v3/titles' || method==='v3/write'){
      const request = v3Commands[method].parse(raw);
      return this.withMethods(request.account_id,()=>this.generate(request,signal));
    }
    return this.edit(method,raw,signal);
  }
  private async edit(method:Exclude<V3Command,'v3/write'|'v3/titles'>,raw:unknown,signal:AbortSignal){
    return this.access.lock(async()=>{
      const {account_id:account}=v3Commands[method].parse(raw);
      this.access.active(account);signal.throwIfAborted();
      if(method==='v3/persona/read')return this.summary(await this.voice(account));
      if(method==='v3/methods/import' || method==='v3/methods/select'){
        const req=v3Commands[method].parse(raw);
        const row=await this.voice(account);
        if(req.revision!==row.revision)throw conflict();
        const history=[...(row.methods?.history ?? [])];
        let active:string;
        if('json' in req){
          if(Buffer.byteLength(req.json)>maxMethodBytes)throw Error('方法包超过 192 KB');
          const pack = this.parsePack(req.json);
          active=packKey(pack);
          const prior=choices(row.methods).find(p=>packKey(p)===active);
          if(prior && hash(prior)!==hash(pack))throw Error('同版本内容不同，请使用新的方法包版本号');
          const stored=history.some(item=>packKey(item)===active);
          if(stored && active===this.summary(row).methods.active)return this.summary(row);
          if(!stored){
            if(history.length>=12)throw Error('已保留 12 个方法版本，无法再导入');
            history.push(pack);
          }
        }else{
          active=req.key;
          if(!choices(row.methods).some(p=>packKey(p)===active))throw Error('该账号未导入此方法版本');
        }
        const persona = active===this.summary(row).methods.active ? row.persona : 'none';
        const next=v3DefaultPersona.parse({revision:row.revision+1,persona,methods:{active,history}});
        await (await this.open()).table('personas').put(account,next);
        return this.summary(next);
      }
      if(method==='v3/persona/save'){
        const req=v3Commands[method].parse(raw), current=await this.voice(account);
        if(req.revision!==current.revision)throw conflict();
        const voices = selectedPack(current.methods).voices;
        if(req.persona!=='none' && !voices[req.persona==='shen-neutral'?0:1])throw Error('当前方法包无此人设');
        const next={...current,persona:req.persona,revision:current.revision+1};
        await (await this.open()).table('personas').put(account,next);return this.summary(next);
      }
      if(method==='v3/sessions/list'){
        const db=await this.open(), prefix=account+'.';
        const ids=new Set<string>();
        for(const name of ['sessions','drafts']) for(const k of db.table(name).keys()) if(k.startsWith(prefix))ids.add(k.slice(prefix.length));
        const items:V3SessionSummary[]=[];
        for(const id of ids){
          signal.throwIfAborted();
          const row=await this.get(account,id);
          if(row)await this.reconcile(row);
          if(row?.articleId)continue;
          const draft=this.currentDraft(db,account,id,row);
          if(!row && !draft)continue;
          let firstSource='';
          try {
            if(row)firstSource=(await this.sources(row)).materials[0]?.label ?? '';
            if(draft)firstSource=(await this.access.library.resolveV3Materials(account,draft.fields.materials,'local')).materials[0]?.label ?? '';
          } catch {continue;}
          const fields=draft?.fields, last=row?.attempts.at(-1);
          const entry=fields?.entry ?? (last?.kind==='write' && !row?.titles ? 'title' : 'materials');
          const topic=(entry==='title' ? fields?.directTitle || last?.title : fields?.editedTitle || fields?.topic) ||
            row?.topic || fields?.directTitle || fields?.topic || '';
          const materialCount=(fields?.materials ?? row?.materials ?? []).length;
          if(!topic.trim() && !materialCount && !fields?.directPromise && !row?.titles)continue;
          items.push({sessionId:id,entry,topic:topic.trim() || firstSource,materialCount,candidateCount:row?.titles?.candidates.length ?? 0,updatedAt:draft?.updatedAt ?? row!.updatedAt});
        }
        return {items:items.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.sessionId.localeCompare(b.sessionId))};
      }
      const {sessionId}=v3Commands[method].parse(raw);
      const row=await this.get(account,sessionId);
      if(row)await this.reconcile(row);
      const db=await this.open(), draftKey=key(account,sessionId);
      const storedDraft=db.table('drafts').get(draftKey);
      const draftRevision=storedDraft ? v3Draft.parse(storedDraft).draftRevision : 0;
      if(method==='v3/sessions/saveDraft'){
        const req=v3Commands[method].parse(raw);
        if(req.baseRevision!==(row?.revision ?? 0) || row?.articleId || row?.attempts.at(-1)?.status==='running')throw conflict();
        assertBusinessData(req.fields);
        if(row)await this.sources(row);
        await this.access.library.resolveV3Materials(account,req.fields.materials,'local');
        if(req.draftRevision!==draftRevision){
          const previous=this.currentDraft(db,account,sessionId,row);
          if(req.draftRevision===draftRevision-1 && previous && hash(previous.fields)===hash(req.fields))return {draftRevision};
          throw conflict();
        }
        await db.table('drafts').put(draftKey,{...req,draftRevision:draftRevision+1,updatedAt:now()});
        return {draftRevision:draftRevision+1};
      }
      if(method==='v3/restrictMaterial'){
        const req=v3Commands[method].parse(raw);
        if(!row || row.revision!==req.revision)throw conflict();
        const copies=row.materials.filter(m=>(m.kind==='paste' || m.kind==='markdown') && m.id===req.materialId);
        if(!copies.length)throw Error('请在原资料库调整此来源授权');
        for(const item of copies){
          if(!('rights' in item))throw Error('只有导入方可更改资料权限');
          for(const name of Object.keys(req.rights) as (keyof typeof req.rights)[]){
            if(req.rights[name] && !item.rights[name])throw Error('撤权操作不能扩大已有授权');
          }
          item.rights=req.rights;
        }
        row.updatedAt=now();row.revision++;await this.put(row);
        return {sessionId,revision:row.revision,restricted:true};
      }
      if(method==='v3/read'){
        const draft=this.currentDraft(db,account,sessionId,row);
        if(!row && !draft)throw Error('当前账号没有这份创作会话');
        const materialView=draft && await this.access.library.resolveV3Materials(account,draft.fields.materials,'local');
        const base=row ?? {account_id:account,sessionId,revision:0,topic:draft!.fields.topic,materials:draft!.fields.materials,
          digest:materialView!.digest,attempts:[],updatedAt:draft!.updatedAt};
        return {...await this.view(base),draftRevision,...(draft && {resumeDraft:draft.fields,
          draftCoverage:materialView!.materials.map(({order,id,version,label,from,to,totalChars,contentHash})=>({order,id,version,label,from,to,totalChars,contentHash}))})};
      }
      const req=v3Commands['v3/prepare'].parse(raw);
      assertBusinessData(req);
      if((row?.revision ?? 0)!==req.revision)throw conflict();
      if(row?.articleId || row?.attempts.at(-1)?.status==='running')throw Error('已生成或运行中的会话不能更换来源，请新建创作会话');
      if(row?.attempts.length)await this.sources(row);
      const bundle=await this.access.library.resolveV3Materials(account,req.materials,'local');
      if(row?.attempts.length && (row.topic!==req.topic || row.digest!==bundle.digest))
        throw Error('已有模型任务的素材清单已固定，请用调整后的材料新建会话');
      if(row?.attempts.length && hash(row.materials)!==hash(req.materials))throw Error('已使用的素材授权只能通过撤权操作收紧');
      const updated:V3Session={...req,revision:req.revision+1,digest:bundle.digest,attempts:row?.attempts ?? [],
        ...(row?.titles && {titles:row.titles}),updatedAt:now()};
      await this.put(updated);return this.view(updated);
    });
  }

  private currentDraft(db:StorageDomainHandle,account:string,id:string,row:V3Session|undefined){
    const raw=db.table('drafts').get(key(account,id));
    if(!raw)return undefined;
    const draft=v3Draft.parse(raw);
    return !row?.articleId && draft.account_id===account && draft.sessionId===id && draft.baseRevision===(row?.revision ?? 0) ? draft : undefined;
  }

  private async generate(req:ModelAction,signal:AbortSignal){
    const account=req.account_id, id=req.sessionId, token=key(account,id);
    const fingerprint=hash(req);
    const writing='selection' in req;
    const kind=writing?'write':'titles';
    const start=await this.access.lock(async()=>{
      this.access.active(account);signal.throwIfAborted();
      const row=await this.get(account,id);
      if(!row)throw Error('请先准备本次创作素材');
      await this.reconcile(row);
      const prior=row.attempts.find(a=>a.requestId===req.requestId);
      if(prior){
        if(prior.fingerprint!==fingerprint)throw Error('相同请求标识不能用于另一份输入');
        return {cached:await this.view(row)};
      }
      if(row.revision!==req.revision)throw conflict();
      if(row.articleId || this.inflight.has(token))throw Error('已经生成文章或有任务运行中');
      const writer=await this.access.writer(account);
      const {provider,model}=writer.settings.llmDefault;
      if(!provider || !model)throw Error('请先选择已授权的文本模型');
      const bundle=await this.sources(row,'generation',provider);
      const context=await this.access.audience(account);
      let title='',promise='';
      if(writing){
        const selection=req.selection;
        if(selection.kind==='custom'){
          title=selection.title;promise=selection.promise || selection.title;
        }else{
          const candidate=row.titles?.candidates.find(c=>c.id===selection.candidateId);
          if(!candidate || candidate.eliminated)throw Error('该候选不可用，请选择有效候选或自拟标题');
          title=candidate.text;promise=candidate.promise;
        }
      }else if(!row.topic && !bundle.materials.length){
        throw Error('生成标题前请先输入主题或参考材料');
      }
      const requestedPersona = writing ? req.persona : 'none';
      const persona = requestedPersona === 'default' ? (await this.voice(account)).persona : requestedPersona;
      const method=writing?methodAssets().body:methodAssets().title;
      const attempt:V3Attempt={kind,requestId:req.requestId,inputRevision:req.revision,fingerprint,
        status:'running',startedAt:now(),provider,model,methodHash:method.promptSha256,methodVersion:method.promptVersion,
        ...(writing?{title,promise,persona}:{})};
      row.attempts.push(attempt);row.revision++;row.updatedAt=now();
      await this.put(row);this.inflight.add(token);
      const materials=bundle.materials.map(m=>({title:m.label,text:m.text,source:m.id+'@'+m.version+
        ' ['+m.from+','+m.to+')'+(m.rights.quote?'':'（仅供理解，不可直接引用）')}));
      return {row,writer,provider,model,materials,title,promise,persona,context};
    });
    if('cached' in start)return start.cached;
    const {row,writer,provider,model,materials,title,promise,persona,context}=start;
    const verify=async()=>{
      this.access.active(account);signal.throwIfAborted();
      const latest=await this.get(account,id);
      if(latest?.revision!==row.revision || latest.attempts.at(-1)?.requestId!==req.requestId)throw conflict();
      if(writer.settings.llmDefault.provider!==provider || writer.settings.llmDefault.model!==model)
        throw Error('文本模型已变化，请重新确认');
      await this.sources(row,'generation',provider);
    };
    try {
      const args={topic:row.topic,materials,accountContext:context};
      const check=()=>this.access.lock(verify);
      const route={provider,model};
      const result=writing ? await writer.generateV3Body({...args,title,promise,persona},signal,route,check)
        : await writer.generateV3Titles(args,signal,route,check);
      return await this.access.lock(async()=>{
        await verify();
        const attempt=row.attempts.at(-1)!;
        attempt.usage=result.usage;attempt.inputBytes=result.inputBytes;
        if('markdown' in result){
          assertBusinessData(result.markdown);
          const article=await writer.createV3Article(id,title,result.markdown);
          row.articleId=article.id;
        }else{row.titles=result.output;}
        attempt.endedAt=now();attempt.status='succeeded';row.revision++;row.updatedAt=attempt.endedAt;
        await this.put(row);return this.view(row);
      });
    }catch(error){
      await this.access.lock(async()=>{
        const latest=await this.get(account,id);
        const attempt=latest?.attempts.at(-1);
        if(!latest || attempt?.requestId!==req.requestId || attempt.status!=='running')return;
        if(writing && writer.listArticles().some(a=>a.id===articleKey(id))){
          latest.articleId=articleKey(id);attempt.status='succeeded';
        }else{
          attempt.status='failed';attempt.error=redactLogText(error instanceof Error?error.message:'生成失败').slice(0,800);
        }
        attempt.endedAt=now();latest.updatedAt=attempt.endedAt;latest.revision++;
        await this.put(latest);
      });
      throw error;
    }finally{this.inflight.delete(token);}
  }
  async close(){await (await this.domain)?.close();}
}
