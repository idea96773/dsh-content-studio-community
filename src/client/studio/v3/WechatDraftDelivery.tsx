import { useEffect, useState } from 'react';
import type { WewriteRpc } from '../../lib/rpc';
import type { DraftAttempt, WechatDraftStatus } from '@/shared/wechat-draft';
import type { PendingLayoutOutput } from '@/shared/delivery';
import { StudioButton } from '../ui';

export function WechatDraftDelivery({rpc,account,accountName,article,preview,applied}:{
  rpc:WewriteRpc;account:string;accountName:string;article:string;preview:PendingLayoutOutput|null;applied:boolean;
}) {
  const [status,setStatus]=useState<WechatDraftStatus>();
  const [appId,setAppId]=useState('');
  const [secret,setSecret]=useState('');
  const [mediaId,setMediaId]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const scope={account_id:account,articleId:article};
  const refresh=(signal?:AbortSignal)=>rpc.call<WechatDraftStatus>('wechatDraft/status',scope,signal).then(s=>{if(!signal?.aborted)setStatus(s);});
  useEffect(()=>{
    const controller=new AbortController();
    void refresh(controller.signal).catch(()=>{if(!controller.signal.aborted)setMessage('无法读取当前公众号配置');});
    return ()=>controller.abort();
  },[rpc,account,article,preview]);
  async function act(action:'configure'|'send'|'check'|'diagnose'|'absent') {
    if(busy || !status)return;
    setBusy(true);setMessage('');
    try {
      if(action==='configure'){
        const value=secret;setSecret('');
        await rpc.call('wechatDraft/configure',{account_id:account,appId:appId.trim(),secret:value.trim()});
        setMessage('已保存至当前工作账号的本机凭据库');
      } else if(action==='diagnose'){
        const result=await rpc.call<{hint:string}>('wechatDraft/diagnose',{...scope,appId:status.appId});
        setMessage(result.hint);
      } else if(action==='absent' && status.attempt){
        if(!window.confirm('已在指定公众号后台核实该次草稿没有创建？确认仅登记核对结果。'))return;
        await rpc.call('wechatDraft/confirmAbsent',{...scope,appId:status.appId,attemptId:status.attempt.id,checkedInConsole:true});
        setMessage('已登记人工核对结果。');
      } else {
        let receipt:DraftAttempt;
        if(action==='check' && status.attempt) receipt=await rpc.call('wechatDraft/reconcile',{...scope,appId:status.appId,attemptId:status.attempt.id,mediaId:mediaId.trim() || undefined});
        else if(action==='send' && applied && preview) receipt=await rpc.call('wechatDraft/send',{...scope,appId:status.appId,artifactHash:preview.artifactHash,
          sourceVersion:preview.sourceVersion,expectedLayoutRevision:preview.layoutRevision,coverKey:status.coverKey});
        else return;
        setMessage('已读取微信草稿，标题、摘要、正文及封面素材匹配 · '+receipt.mediaId);
      }
    } catch(error){setMessage(error instanceof Error ? error.message : String(error));}
    finally{try{await refresh();}catch{setMessage(m=>m+' 请刷新平台回执');}setBusy(false);}
  }
  const prior=status?.attempt;
  const unresolved=prior?.state==='created' || prior?.state==='uncertain';
  const delivered=prior?.state==='verified' && prior.artifactHash===preview?.artifactHash && prior.sourceVersion===preview?.sourceVersion &&
    prior.layoutRevision===preview?.layoutRevision && prior.coverKey===status?.coverKey;
  return <details className="v3-fold"><summary>微信公众号草稿箱{delivered ? ' · 已回读' : unresolved ? ' · 待核对' : ''}</summary>
    <p>{accountName} · {status?.appId || '尚未绑定公众号'}</p>
    <details key={status?.appId || 'new'} open={!status?.configured}><summary>{status?.configured ? '更新绑定凭据' : '绑定公众号'}</summary>
      <div className="v3-wechat-binding">
        <label>AppID <input aria-label="草稿公众号 AppID" value={appId} onChange={e=>setAppId(e.target.value)} autoComplete="off"/></label>
        <label>AppSecret <input aria-label="草稿公众号 AppSecret" type="password" value={secret} onChange={e=>setSecret(e.target.value)} autoComplete="new-password"/></label>
        <StudioButton disabled={!status || busy || !appId || !secret} onClick={()=>void act('configure')}>绑定当前公众号</StudioButton>
      </div>
    </details>
    {status?.configured && <StudioButton disabled={busy} onClick={()=>void act('diagnose')}>测试微信连接</StudioButton>}
    <p>{status?.independent ? '独立方图保留在本地。微信使用同一宽封面居中裁出分享方图。' : '微信使用一个永久封面素材，并按焦点裁出横幅与分享方图。'}</p>
    {!status?.hasCover && <p>请先在智能配图中绑定宽封面。</p>}
    <StudioButton disabled={busy || !status?.configured || !applied || !preview || !!preview.missingImages || !status.hasCover || unresolved || delivered}
      onClick={()=>void act('send')}>发送一篇到草稿箱</StudioButton>
    {prior && <p>草稿回执 · r{prior.layoutRevision} · {{uncertain:'创建结果待核对',created:'已创建，等待读取核对',verified:'平台回读一致',rejected:'微信已拒绝',absent:'人工核对未创建'}[prior.state]} {prior.mediaId}</p>}
    {prior?.state==='verified' && <p>{prior.cropReadback==='matched'?'平台已回传匹配的裁切坐标':'平台未返回裁切坐标'}，实际展示请在后台和手机预览核对。</p>}
    {unresolved && <div>{!prior.mediaId && <label>已知草稿 media_id（可选） <input value={mediaId} onChange={e=>setMediaId(e.target.value)}/></label>}
      <StudioButton disabled={busy} onClick={()=>void act('check')}>核对平台草稿</StudioButton>
      {prior.state==='uncertain' && <StudioButton disabled={busy} onClick={()=>void act('absent')}>登记后台已核实未创建</StudioButton>}</div>}
    {message && <p role="status">{message}</p>}
  </details>;
}
