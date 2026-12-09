import { useEffect, useRef, useState } from 'react';
import type { DailySettings, DailyView } from '@/shared/daily-production';
import type { WritingSummary } from '@/shared/writing-brief';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton } from './ui';
import './DailyProduction.css';

const timeLabel=(iso:string|null)=>iso ? new Date(iso).toLocaleString() : '尚无';
const entryStatus={reserved:'等待启动',submitted:'已发起',failed:'启动失败',skipped:'已跳过'};
export function DailyProductionPanel({account,rpc,items}:{account:string;rpc:WewriteRpc;items?:WritingSummary[]}) {
  const [open,setOpen]=useState(false),[view,setView]=useState<DailyView>(),[settings,setSettings]=useState<DailySettings>();
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
  const alive=useRef(true),locked=useRef(false),request=useRef(0);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    if(!open)return;
    const seq=++request.current, controller=new AbortController();
    rpc.call<DailyView>('daily/read',{account_id:account},controller.signal).then(next=>{
      if(!controller.signal.aborted && seq===request.current){ setView(next);setSettings(next.settings);setError(''); }
    }).catch(e=>{ if(!controller.signal.aborted && seq===request.current)setError(e instanceof Error?e.message:String(e)); });
    return ()=>controller.abort();
  },[account,rpc,open,refresh]);
  async function save() {
    if(!view || !settings || locked.current)return;
    locked.current=true;setBusy(true);setError('');setNotice('');request.current++;
    try {
      const next=await rpc.call<DailyView>('daily/save',{account_id:account,revision:view.revision,settings});
      if(alive.current) { setView(next);setSettings(next.settings);setNotice(next.settings.enabled?'已保存，宿主将按时启动本账号写作。':'每日生产已关闭。'); }
    }catch(e){if(alive.current)setError(e instanceof Error?e.message:String(e));}
    finally{ locked.current=false;if(alive.current)setBusy(false); }
  }
  const batch=view?.history.at(-1);
  return <section className="wb-paper dp-panel" aria-label="每日生产设置">
    <header><h2>每日生产</h2><StudioButton aria-expanded={open} disabled={busy} onClick={()=>{setOpen(!open);setNotice('');}}>
      {open?'收起设置':'查看设置'}</StudioButton></header>
    {open && <>{error && <p role="alert" className="wb-error">{error}</p>}{notice && <p role="status">{notice}</p>}
      {settings && view ? <><p>宿主运行时按账号处理已确认的任务书。切换工作账号或关闭本页面后仍会执行，模型调用按实际用量计费。</p>
        <form onSubmit={e=>{e.preventDefault();void save();}}><fieldset disabled={busy}>
          <label className="dp-check"><input type="checkbox" checked={settings.enabled} onChange={e=>setSettings({...settings,enabled:e.target.checked})}/>启用本账号每日生产</label>
          <div className="dp-fields"><label>宿主本地时间（{view.timeZone}）<input type="time" required value={settings.time} onChange={e=>setSettings({...settings,time:e.target.value})}/></label>
          <label>每日任务上限（含重试）<input type="number" min="1" max="30" required value={settings.limit || ''}
            onChange={e=>setSettings({...settings,limit:Number(e.target.value)})}/></label></div>
          <label className="dp-check"><input type="checkbox" checked={settings.retryFailures} onChange={e=>setSettings({...settings,retryFailures:e.target.checked})}/>下一批允许重试失败或中断的写作</label>
          <small>宿主停机时保留计划。恢复后合并错过的日期，仅执行最近一批，占用恢复当日的上限。任务完成后进入人工审核。</small>
        </fieldset><footer><button className="cs-button cs-primary" type="submit" disabled={busy || JSON.stringify(settings)===JSON.stringify(view.settings)}>保存每日生产设置</button>
          <StudioButton disabled={busy} onClick={()=>{setNotice('');setRefresh(n=>n+1);}}>重新读取设置</StudioButton></footer></form>
        <div className="dp-times"><span>上次启动 <strong>{timeLabel(batch?.startedAt??null)}</strong></span>
          <span>下次计划 <strong>{view.settings.enabled?timeLabel(view.nextAt):'已关闭'}</strong></span></div>
        {!!view.history.length && <details><summary>最近执行记录（{view.history.length} 批）</summary>
          {[...view.history].reverse().map(b=><div key={b.startedAt} className="dp-batch"><strong>{timeLabel(b.startedAt)} · {b.late?'补跑':'按期执行'}</strong>
            <small>原计划 {timeLabel(b.scheduledAt)} · {b.finishedAt?'已处理':'处理中'}</small>
            {b.message && <p>{b.message}</p>}
            {b.items.map(i=>{const row=items?.find(r=>r.id===i.id && r.revision===i.revision && r.status!=='stale');
              return <p key={i.id}>{row?.title || '任务书 '+i.id.slice(0,8)} · {entryStatus[i.status]}{i.message?' · '+i.message:''}
                {row?.attempt?.runId === i.runId && i.runId && row?.attempt && ' · '+({queued:'排队中',running:'写作中',succeeded:'成稿完成',failed:'写作失败',cancelled:'已取消',interrupted:'已中断'})[row.attempt.status]}</p>;})}
          </div>)}</details>}
      </> : <StudioButton onClick={()=>setRefresh(n=>n+1)}>{error?'重试读取':'读取设置…'}</StudioButton>}</>}
  </section>;
}
