import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {StudioAccounts} from '@/host/accounts';
import {WeWriteService} from '@/host/service';
import {registerWewriteRpc} from '@/host/rpc';
import type {LlmService,RpcHandler} from '@/host/platform';
import type {V3Session} from '@/shared/v3-workflow';
import type {ArticleDetail} from '@/shared/contract';
import {makeTitleOutput} from '../fixtures/title-lab';
import {MemoryDomain,makeCredentials,silentLogger} from './service-harness';
import {generalMethods} from '@/shared/general-methods';
import type { MethodSummary } from '@/shared/method-pack';


const tail='装订前将纸张按页码排序，先试印一份。';
const titleRows=makeTitleOutput('feishu','topic');
async function setup(){
  const backing=new Map<string,MemoryDomain>();
  const storage={open:async({name}:{name:string})=>{
    if(!backing.has(name))backing.set(name,new MemoryDomain());return backing.get(name)!;
  }};
  const stream=vi.fn(async function* (req:{purpose:string}){
    yield {type:'text-delta',index:0,text:req.purpose==='studio-v3-title'?JSON.stringify(titleRows):'## 可核实的资料\n\n'+tail};
    yield {type:'finish',reason:{kind:'stop'}};
  });
  const deps={logger:silentLogger,credentials:makeCredentials().service,llm:{stream,resolveModelInfo:async()=>({context:{contextWindow:65536}})} as unknown as LlmService,
    fetchImpl:()=>Promise.reject(Error('offline fixture'))};
  const workspace=await WeWriteService.open({...deps,domain:await storage.open({name:'root'})});
  await workspace.setConfig({llmDefault:{provider:'deepseek-account',model:'offline'}});
  const registry=await storage.open({name:'accounts'});
  let accounts=new StudioAccounts(registry,storage,workspace,deps);
  const create=async(name:string)=>(await accounts.command('accounts/create',{name,track:'印刷',platformId:'',notes:''})).accounts.at(-1)!.account_id;
  const a=await create('试验甲'),b=await create('试验乙');
  const select=(id:string)=>accounts.command('accounts/select',{id,expected:accounts.current});
  await select(a);
  let rpc!:RpcHandler;
  const connect=()=>registerWewriteRpc({handle:(_,fn)=>{rpc=fn;return ()=>{};}},workspace,undefined,accounts);
  await connect();
  const call=async<T=V3Session>(endpoint:string,payload:object={})=>{
    const result=await rpc(endpoint,{account_id:a,...payload},new AbortController().signal) as {ok:boolean;value:T;error?:{message:string}};
    if(!result.ok)throw Error(result.error?.message);return result.value;
  };
  const restart=async()=>{await accounts.dispose(); accounts=new StudioAccounts(registry,storage,workspace,deps);await connect();};
  return {a,b,call,stream,storage,select,restart,close:async()=>{await accounts.dispose();await workspace.dispose();}};
}


type Response = {revision:number;persona:string;methods:MethodSummary};
it('uses a local version only in its account, keeps it after restart and restores earlier versions',async()=>{
  const f=await setup();
  try {
    const sample={...generalMethods,id:'paper',name:'印刷指南',preferences:'面向首次装订的读者',
      rules:{...generalMethods.rules,...(await import('@/shared/title-lab')).TITLE_RULES.feishu},
      voices:[{name:'编辑',text:'用读书会编辑的声音。'}]};
    const apply=(revision:number,pack:unknown)=>f.call<Response>('v3/methods/import',{revision,json:JSON.stringify(pack)});
    const first=await apply(0,sample);
    expect(first.persona).toBe('none');
    expect(JSON.stringify(first)).not.toContain(sample.preferences);
    expect(await apply(1,sample)).toEqual(first);
    await expect(apply(1,{...sample,script:'echo bad'})).rejects.toThrow();
    await expect(apply(1,{...sample,body:'<script>bad</script>'})).rejects.toThrow();
    await expect(apply(1,{...sample,body:'替换'})).rejects.toThrow();
    await expect(apply(0,{...sample,version:'2.0.0'})).rejects.toThrow();
    await apply(1,{...sample,version:'2.0.0',preferences:'只在新版出现'});
    await f.restart();
    const current=await f.call<Response>('v3/persona/read');
    expect(current.methods.active).toBe('paper@2.0.0');
    const restored=await f.call<Response>('v3/methods/select',{key:'paper@1.0.0',revision:2});
    expect(restored.methods.voices).toEqual(['编辑']);
    const sessionId=randomUUID();
    const prep=await f.call('v3/prepare',{sessionId,revision:0,topic:'如何装订书稿',materials:[]});
    const titles=await f.call('v3/titles',{sessionId,revision:prep.revision,requestId:randomUUID()});
    expect(titles.titles?.candidates).toHaveLength(15);
    const article=await f.call('v3/write',{sessionId,revision:titles.revision,requestId:randomUUID(),selection:{kind:'candidate',candidateId:'c1'}});
    expect(article.attempts.at(-1)?.methodVersion).toBe('paper@1.0.0/body');
    const requests=JSON.stringify(f.stream.mock.calls);
    expect(requests).toContain(sample.preferences);
    expect(requests).not.toContain('只在新版出现');
    expect(requests).not.toContain(sample.voices[0].text);
    const saved=await f.call<{data:ArticleDetail}>('accounts/call',{method:'article/get',payload:{id:article.articleId}});
    expect(saved.data.markdown).toContain(tail);
    await f.select(f.b);
    expect(JSON.stringify(await f.call('v3/persona/read',{account_id:f.b}))).not.toContain('paper@');
    await expect(f.call('v3/methods/select',{account_id:f.b,revision:0,key:'paper@1.0.0'})).rejects.toThrow();
  } finally {await f.close();}
});

it('keeps method context isolated across concurrent cover and writing requests',async()=>{
  const {usingPack}=await import('@/host/method-context');
  const {renderV3TitlePrompt,renderV3BodyPrompt,renderV3ImagePlanPrompt,renderV3CoverPlanPrompt,
    assembleWechatCoverRenderPrompt}=await import('@/host/v3-methods');
  await Promise.all(['印刷','阅读'].map(tag=>usingPack({...generalMethods,preferences:tag,
    coverRenderWide:tag+'【cover_headline】'},async()=>{
    await Promise.resolve();
    const base={title:'怎样装订',markdown:'试印后核对顺序',topic:'装订',materials:[]};
    expect(renderV3TitlePrompt(base).system).toContain(generalMethods.title);
    expect(renderV3BodyPrompt({...base,promise:base.title}).system).toContain(tag);
    expect(renderV3ImagePlanPrompt(base).system).toContain(tag);
    expect(renderV3CoverPlanPrompt(base).system).toContain(tag);
    expect(assembleWechatCoverRenderPrompt({articleTitle:base.title,coverHeadline:'试印',coverType:'study'})).toBe(tag+'试印');
  })));
});
