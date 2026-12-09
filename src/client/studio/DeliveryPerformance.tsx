import { useEffect, useState } from 'react';
import { platforms, platformNames, type PerformanceResult, type Platform } from '@/shared/delivery';
import type { WewriteRpc } from '../lib/rpc';
import { Card } from './ui';

const date = (value:string) => new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
export function DeliveryPerformance({accountId,rpc,refresh,open}:{
  accountId:string; rpc:WewriteRpc; refresh:string; open(articleId:string):void;
}) {
  const [platform,setPlatform]=useState<Platform>('wechat'),[days,setDays]=useState(30),[window,setWindow]=useState('');
  const [result,setResult]=useState<{key:string; report:PerformanceResult}>(),[error,setError]=useState('');
  const key=JSON.stringify([accountId,platform,days,window,refresh]);
  useEffect(()=>{
    const request=new AbortController(); setError('');
    rpc.call<PerformanceResult>('delivery/performance',{account_id:accountId,platform,days,...(window?{window}:{})},request.signal)
      .then(report=>{ if(!request.signal.aborted)setResult({key,report}); })
      .catch(e=>{ if(!request.signal.aborted){setResult(undefined);setError(e instanceof Error?e.message:String(e));} });
    return ()=>request.abort();
  },[key,accountId,platform,days,window,rpc]);
  const report=result?.key===key?result.report:undefined;
  return <div className="dl-performance"><Card title="近期表现" aside={<small>账号维度</small>}>
    <div className="dl-compare-filters"><label>比较平台<select value={platform} onChange={e=>{setPlatform(e.target.value as Platform);setWindow('');}}>
      {platforms.map(p=><option key={p} value={p}>{platformNames[p]}</option>)}</select></label>
    <label>统计截止时间<select value={days} onChange={e=>{setDays(Number(e.target.value));setWindow('');}}><option value={30}>近 30 天</option><option value={90}>近 90 天</option><option value={0}>全部日期</option></select></label>
    <label>比较窗口<select value={report?.window || ''} disabled={!report?.windows.length} onChange={e=>setWindow(e.target.value)}>
      {!report?.windows.length && <option value="">暂无统计窗口</option>}{report?.windows.map(label=><option key={label}>{label}</option>)}</select></label></div>
    {error ? <p role="alert">{error}</p> : !report ? <p role="status">正在读取账号运营数据…</p> : !report.total ?
      <p>所选平台和时段尚无可比较的运营记录。</p> : <>
      <dl className="dl-values"><div><dt>比较版本</dt><dd>{report.total}</dd></div>{(['reads','saves'] as const).map(m=><div key={m}>
        <dt>{m==='reads'?'阅读合计':'收藏合计'}</dt><dd>{report[m].reported ? BigInt(report[m].sum).toLocaleString() : '未登记'}</dd>
        <small>{report[m].reported} / {report.total} 版有记录</small></div>)}</dl>
      <p className="dl-note">同一版本、同一窗口采用统计截止时间最新的一条记录。按阅读量排序{report.total>100?'，显示前 100 版':''}。</p>
      <div className="dl-compare-scroll"><table><thead><tr><th>作品与母稿</th><th>阅读</th><th>收藏</th><th>发布至统计截止</th><th>数据来源</th></tr></thead>
      <tbody>{report.rows.map(row=><tr key={JSON.stringify([row.articleId,row.editionId,row.sourceVersion,row.channel,row.publishedAt])}>
        <td><button type="button" onClick={()=>open(row.articleId)} title="打开原稿">{row.title}</button><small>母稿 {row.sourceVersion.slice(0,8)}{row.draftRevision!==undefined?' · 平台稿 v'+row.draftRevision:''}</small></td>
        <td>{row.reads?.toLocaleString()??'未登记'}</td><td>{row.saves?.toLocaleString()??'未登记'}</td>
        <td><time dateTime={row.publishedAt}>{date(row.publishedAt)}</time><small>至 {date(row.observedAt)}</small></td>
        <td>{row.source}<small>{row.channel}</small></td></tr>)}</tbody></table></div>
      </>}</Card></div>;
}
