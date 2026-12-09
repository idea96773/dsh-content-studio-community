import { useState } from 'react';
import { feedbackCsvTemplate, parseFeedbackCsv } from '@/shared/feedback-csv';
import { metricNames, platformNames, type FeedbackFields, type MetricName } from '@/shared/delivery';
import type { DeliveryPanelProps } from './DeliveryPage';
import { Card, StudioButton } from './ui';

export function DeliveryImport({view,busy,run}:DeliveryPanelProps) {
  const [rows,setRows]=useState<FeedbackFields[]>([]),[error,setError]=useState('');
  const [loading,setLoading]=useState(false),[name,setName]=useState('');
  function template() {
    const a=document.createElement('a'),url=URL.createObjectURL(new Blob([feedbackCsvTemplate],{type:'text/csv;charset=utf-8'}));
    a.href=url;a.download='运营数据表头.csv';document.body.append(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function read(file?:File) {
    setRows([]);setName('');setError('');if(!file)return;
    setLoading(true);
    try { if(file.size>1_000_000)throw Error('CSV 最多支持 1 MB');const rows=parseFeedbackCsv(await file.text());setName(file.name);setRows(rows); }
    catch(e){setError(e instanceof Error?e.message:String(e));}finally{setLoading(false);}
  }
  return <Card title="从 CSV 导入"><div className="dl-form">
    <p>导入到《{view.article.title}》。按模板表头整理数据，发布时间与统计时间填写本地时间或带时区的 ISO 时间；相同记录会自动跳过。</p>
    <div><StudioButton onClick={template}>下载 CSV 表头</StudioButton></div>
    <label>选择 UTF-8 CSV 文件<input type="file" accept=".csv,text/csv" disabled={busy || loading}
      onChange={e=>{const f=e.target.files?.[0];e.target.value='';void read(f);}}/></label>
    {error && <div role="alert" className="dl-alert">{error}</div>}
    {!!rows.length && <><b>{name} · {rows.length} 条待核对</b><ul className="dl-log">{rows.slice(0,3).map((f,i)=><li key={i}>
      {platformNames[f.platform]} · {f.channel} · {f.window}<small>{Object.entries(f.metrics).map(([k,v])=>metricNames[k as MetricName]+' '+v).join('　')}</small></li>)}</ul>
      <StudioButton primary disabled={busy} onClick={()=>void run('delivery/importFeedback',{rows},'CSV 已处理，相同记录已跳过。')}>确认导入 {rows.length} 条</StudioButton></>}
  </div></Card>;
}
