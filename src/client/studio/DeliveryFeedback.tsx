import { DeliveryImport } from './DeliveryImport';
import { useState } from 'react';
import { metricNames, platformNames, platforms, type MetricName, type Platform } from '@/shared/delivery';
import type { DeliveryPanelProps } from './DeliveryPage';
import { Card } from './ui';

export function DeliveryFeedback(props: DeliveryPanelProps) {
  const { view } = props;
  return <div className="dl-columns"><div className="dl-stack"><Card title="运营记录" aside={<small>{view.feedback.length} 条</small>}>
    {view.feedback.length ? <ul className="dl-log">{[...view.feedback].reverse().map(record => {
      const f = record.fields;
      return <li key={record.id}><b>{platformNames[f.platform]} · {f.channel}</b><p>{record.title}</p>
        <small>{f.window} · {f.source} · 版本 {record.sourceVersion.slice(0,8)}</small>
        <dl className="dl-values">{(Object.keys(metricNames) as MetricName[]).filter(key => f.metrics[key] !== undefined).map(key =>
          <div key={key}><dt>{metricNames[key]}</dt><dd>{f.metrics[key]?.toLocaleString()}</dd></div>)}
          {f.cost !== undefined && <div><dt>成本</dt><dd>¥{f.cost}</dd></div>}</dl>
        <small>发布于 {new Date(f.publishedAt).toLocaleString()}<br/>统计至 {new Date(f.observedAt).toLocaleString()}</small>
        {f.note && <p>{f.note}</p>}</li>;
    })}</ul> : <p>还没有运营记录。取得平台后台数据后，可按发布渠道和统计窗口登记。</p>}
  </Card><DeliveryImport key={view.feedback.length} {...props}/></div><FeedbackForm key={view.feedback.length} {...props}/></div>;
}
function FeedbackForm({view, busy, run}: DeliveryPanelProps) {
  const [platform, setPlatform] = useState<Platform>('wechat'), [editionId, setEditionId] = useState('');
  const editions = view.editions.filter(e=>e.platform === platform);
  return <Card title="登记实测数据"><form className="dl-form" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const read = (name: string) => String(data.get(name) ?? '').trim();
    const metrics = Object.fromEntries(Object.keys(metricNames).filter(k => read(k)).map(k => [k,Number(read(k))]));
    void run('delivery/feedback', {fields:{platform, editionId: editionId || null, channel:read('channel'), source:read('source'),
      window:read('window'), publishedAt:new Date(read('publishedAt')).toISOString(), observedAt:new Date(read('observedAt')).toISOString(),
      metrics, ...(read('cost') ? {cost:Number(read('cost'))} : {}), note:read('note')}}, '运营数据已登记。');
  }}>
    <div className="dl-pair"><label>发布平台<select value={platform} onChange={e=>{setPlatform(e.target.value as Platform);setEditionId('');}}>
      {platforms.map(p=><option value={p} key={p}>{platformNames[p]}</option>)}</select></label>
      <label>发布渠道<input required name="channel" maxLength={200} placeholder="实际发布账号或渠道名称"/></label></div>
    <label>对应稿件版本<select value={editionId} onChange={e=>setEditionId(e.target.value)}>
      <option value="">手工关联当前母稿 · {view.sourceVersion.slice(0,8)}</option>
      {[...editions].reverse().map(e=><option key={e.id} value={e.id}>平台稿 v{e.draftRevision} · {e.title}</option>)}</select></label>
    <div className="dl-pair"><label>实际发布时间<input required name="publishedAt" type="datetime-local"/></label>
      <label>数据统计至<input required name="observedAt" type="datetime-local"/></label></div>
    <div className="dl-pair"><label>统计窗口<input required name="window" placeholder="例如：发布后 24 小时" maxLength={200}/></label>
      <label>数据来源<input required name="source" placeholder="例如：后台数据概览" maxLength={200}/></label></div>
    <fieldset><legend>平台指标</legend><p>至少填写一项。未取得的数据可留空。</p><div className="dl-metrics">
      {Object.entries(metricNames).map(([key,label])=><label key={key}>{label}<input type="number" min="0" step="1" name={key}/></label>)}</div></fieldset>
    <label>实际成本（元，可留空）<input type="number" min="0" step="0.01" name="cost"/></label>
    <label>复盘笔记<textarea name="note" rows={2} maxLength={2000}/></label>
    <button className="cs-button cs-primary" type="submit" disabled={busy}>保存运营记录</button>
  </form></Card>;
}
