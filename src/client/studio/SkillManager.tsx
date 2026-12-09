import { useEffect, useRef, useState } from 'react';
import type { SkillCatalog, SkillEntry, SkillInspection } from '@/shared/studio-skills';
import { useAccountContext } from './account-context';
import { useStore } from '../store';
import { StudioButton } from './ui';
import './first-delivery.css';

async function digest(value:string) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}

export function SkillManager(){
  const {directory,strategyRpc:rpc}=useAccountContext()!;
  const {navigate}=useStore();
  const account=directory.current;
  const [catalog,setCatalog]=useState<SkillCatalog>(),[preview,setPreview]=useState<SkillInspection>();
  const [name,setName]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[stamp,setStamp]=useState(0);
  const [consent,setConsent]=useState(false);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>{
    const op=new AbortController();setCatalog(undefined);setPreview(undefined);setConsent(false);setError('');setBusy(false);
    if(account)void rpc.call<SkillCatalog>('skills/list',{account_id:account},op.signal)
      .then(data=>{if(!op.signal.aborted)setCatalog(data);}).catch(e=>{if(!op.signal.aborted)setError(String(e));});
    return ()=>{op.abort();active.current?.abort();};
  },[rpc,account,stamp]);
  async function act(fn:(signal:AbortSignal)=>Promise<void>){
    if(active.current)return;
    const op=new AbortController();active.current=op;setBusy(true);setError('');
    try{await fn(op.signal);}catch(e){if(!op.signal.aborted)setError(String(e));}
    finally{if(active.current===op)active.current=null;if(!op.signal.aborted)setBusy(false);}
  }
  async function inspect(item:SkillEntry, version:'account'|'installed' = item.pinned ? 'account' : 'installed'){
    await act(async signal=>{
      const data=await rpc.call<SkillInspection>('skills/inspect',{account_id:account,name:item.name,version},signal);
      if(!signal.aborted){setPreview(data);setConsent(false);}
    });
  }
  async function mutate(method:string,payload:object){
    await act(async signal=>{
      const data=await rpc.call<SkillCatalog>(method,{account_id:account,revision:catalog?.revision,...payload},signal);
      if(!signal.aborted){setCatalog(data);setPreview(undefined);setConsent(false);}
    });
  }
  const current=catalog?.items.find(row=>row.name===preview?.name);
  return <main className="cs-home release-page"><header className="cs-heading"><div><h1>Skill 管理</h1><p>查看本机原件，选择这个账号生成文章时使用的写作方法。</p></div></header>
    {!account?<section className="release-card"><p>请先选择工作账号。</p><StudioButton onClick={()=>navigate({kind:'accounts'})}>进入账号管理</StudioButton></section>:<>
    {error&&<p role="alert" className="release-error">{error} <StudioButton onClick={()=>setStamp(n=>n+1)}>刷新</StudioButton></p>}
    <div className="release-grid"><section className="release-card"><h2>账号方法库</h2>
      {!catalog&&!error&&<p role="status">正在读取本机方法…</p>}
      {catalog?.items.map(item=><div key={item.name} className="release-item"><div><strong>{item.description}</strong><small>{item.name} · {item.enabled?'已用于写作':item.pinned?'已导入 '+item.pinned.slice(0,8):item.installed?'本机可用':'待导入'}</small></div>
        {item.pinned && item.installed && item.pinned!==item.installed && <StudioButton disabled={busy} onClick={()=>void inspect(item,'installed')}>查看本机新版</StudioButton>}
        <StudioButton disabled={busy || (!item.installed&&!item.pinned)} onClick={()=>void inspect(item)}>查看</StudioButton></div>)}
      </section><section className="release-card"><h2>{preview?'方法原文':'导入自定义方法'}</h2>{preview?<>
       <p>{preview.name} · {preview.hash.slice(0,12)}</p><pre className="release-source">{preview.instructions}</pre>
       {!!current?.history.length&&<details><summary>版本及启停记录</summary><ul>{current.history.slice().reverse().map((h,i)=><li key={i}>{new Date(h.at).toLocaleString()} · {{import:'导入',enable:'启用',disable:'停用'}[h.action]} · {h.hash.slice(0,10)}</li>)}</ul></details>}
       <div className="release-actions">{current?.pinned!==preview.hash&&<StudioButton primary disabled={busy} onClick={()=>void mutate('skills/import',{name:preview.name,hash:preview.hash,instructions:preview.instructions})}>将此版本保存到账号</StudioButton>}
       {current?.pinned===preview.hash && current.role==='writing' && (current.enabled?
        <StudioButton disabled={busy} onClick={()=>void mutate('skills/enable',{name:current.name,enabled:false})}>停用写作方法</StudioButton>:
        <><label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>允许生成文章时将此版本的方法原文发送给文本模型</label>
        <StudioButton primary disabled={busy||!consent} onClick={()=>void mutate('skills/enable',{name:current.name,enabled:true})}>启用写作方法</StudioButton></>)}
       {current?.role==='reference'&&<small>由对应的审核、标题或排版工具使用，可在这里查阅原文。</small>}
       <StudioButton disabled={busy} onClick={()=>setPreview(undefined)}>关闭原文</StudioButton></div></>:<>
       <p>选择本地 SKILL.md。导入后可以先核对原文，再为这个账号启用。</p>
       <label className="release-field">方法标识<input value={name} placeholder="例如 my-editorial-style" onChange={e=>setName(e.target.value)}/></label>
       <label className="release-field">本地方法文件<input type="file" accept=".md" disabled={busy||!catalog} onChange={e=>{
          const f=e.target.files?.[0];e.target.value='';if(!f)return;
          void act(async signal=>{if(!/^[a-z][a-z0-9-]{0,79}$/.test(name))throw Error('请先填写英文小写字母开头的方法标识，可含数字和短横线。');
            if(f.size>65000)throw Error('方法原文最多 65 KB');const instructions=await f.text();if(!instructions.trim())throw Error('原文为空');
            const hash=await digest(instructions);if(!signal.aborted){setPreview({hash,instructions,name,origin:'account'});setConsent(false);}
          });
       }}/></label></>}
      </section></div></>}
    </main>;
}
