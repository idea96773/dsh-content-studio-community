import { useEffect, useRef, useState } from 'react';
import type { SectorResults } from '@/shared/sector-results';
import type { ProfileView } from '@/shared/sector-profile';
import type { StoredStrategy } from '@/shared/strategy';
import type { Last30DaysSearchResult, Last30DaysRun } from '@/shared/last30days';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton } from './ui';
import { SectorResultActions } from './SectorResultActions';
import { saveLast30Topic } from './Last30DaysPanel';
import { groupSamples, type Sample } from './track-samples';

type Props = {rpc:WewriteRpc; accountId:string; track:string; compose:(title:string)=>void; added:()=>void};
const message = (e:unknown) => e instanceof Error ? e.message : '读取失败，请重试';

export function TrackHotspots({rpc, accountId, track, compose, added}:Props) {
  const [terms,setTerms] = useState<string[]>([]);
  const [position,setPosition] = useState('');
  const [query,setQuery] = useState(track || '');
  const [used,setUsed] = useState('');
  const [zh,setZh] = useState(true), [cn,setCn] = useState(true);
  const [exclusive,setExclusive] = useState(false), [rights,setRights] = useState(false);
  const [configured,setConfigured] = useState(false);
  const [profile,setProfile] = useState<ProfileView['profile']>(null);
  const [sector,setSector] = useState<SectorResults>();
  const [run,setRun] = useState<Last30DaysRun>();
  const [zhStatus,setZhStatus] = useState('正在读取账号配置'), [cnStatus,setCnStatus] = useState('');
  const [busy,setBusy] = useState(false), [action,setAction] = useState('');
  const [saved,setSaved] = useState<Set<string>>(new Set());
  const [saving,setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const edited = useRef(false);
  const consentVersion = useRef(0);
  function withdrawConsent() {
    consentVersion.current++;
    setSector(undefined);
    setZhStatus('已撤销本次声明，临时线索已清除');
  }
  useEffect(() => {
    const controller = new AbortController();
    const scope = {account_id:accountId};
    const get = <T,>(method:string) => rpc.call<T>(method,scope,controller.signal);
    void Promise.allSettled([get<ProfileView>('sector/profile'),get<{keywords:string[]}>('hotspot/research/overview'),
      get<StoredStrategy|null>('strategy/read'),get<{configured:boolean}>('sector/status')] as const).then(([p,k,s,c])=>{
      if(controller.signal.aborted) return;
      const value = p.status==='fulfilled' ? p.value?.profile : null;
      const pos = s.status==='fulfilled' ? s.value?.strategy.position || '' : '';
      const words = [...new Set([...(value?.core ?? []), ...(k.status==='fulfilled' ? k.value?.keywords ?? [] : []),
        ...(value?.longTail ?? []),value?.name,track].filter((v):v is string=>!!v))];
      setTerms(words); setPosition(pos); setProfile(value ?? null);
      if(!edited.current) setQuery((words[0] || pos).slice(0,120));
      const ready = c.status==='fulfilled' && !!c.value?.configured;
      setConfigured(ready);
      setZhStatus(c.status==='rejected' ? message(c.reason) : !ready ? '未配置访问凭据' : !value ? '请先配置账号赛道' : '待主动检索');
    });
    return ()=>{controller.abort(); request.current?.abort();};
  },[rpc,accountId,track]);

  useEffect(()=>{
    if(!sector) return;
    function expire() { if(sector && sector.expires<=Date.now()) {setSector(undefined); setZhStatus('临时结果已到期');} }
    const timer = setTimeout(expire,Math.max(0,sector.expires-Date.now()));
    document.addEventListener('visibilitychange',expire);
    return ()=>{clearTimeout(timer); document.removeEventListener('visibilitychange',expire);};
  },[sector]);

  async function refresh() {
    if(request.current || !query.trim()) return;
    const ctl = new AbortController();
    request.current=ctl;
    const topic=query.trim(), scope={account_id:accountId};
    setUsed(topic); setRun(undefined); setSector(undefined); setBusy(true); setSaved(new Set()); setAction('');
    const jobs:Promise<void>[]=[];
    if(zh && configured && profile && exclusive && rights) {
      const consent = consentVersion.current;
      setZhStatus('正在检索');
      jobs.push(rpc.call<SectorResults>('sector/search',{...scope,exclusive,displayAuthorized:rights,
        query:{query:topic,source:profile.source,host:'all',days:profile.days,sort:'relevance',count:5}},ctl.signal).then(result=>{
        if(ctl.signal.aborted || consent !== consentVersion.current) return;
        if(result.expires<=Date.now()) throw Error('临时结果已到期');
        setSector(result); setZhStatus(result.items.length+' 条线索'+(result.pending ? '，额度待对账' : ''));
      }).catch(e=>{if(!ctl.signal.aborted && consent===consentVersion.current)setZhStatus(message(e));}));
    } else if (zh && configured && profile) setZhStatus('本次未调用，请确认额度和临时展示许可');
    if(cn) {
      setCnStatus('正在公开检索');
      jobs.push(rpc.call<Last30DaysSearchResult>('last30days/search',{...scope,topic,depth:'quick',refresh:true},ctl.signal).then(result=>{
        if(ctl.signal.aborted) return;
        setRun(result.run); setCnStatus(result.run.items.length+' 条线索');
      }).catch(e=>{if(!ctl.signal.aborted)setCnStatus(message(e));}));
    }
    await Promise.all(jobs);
    if(!ctl.signal.aborted){request.current=null;setBusy(false);}
  }

  async function save(row:Sample) {
    if(!row.local || saving) return;
    setSaving(true);
    try { await saveLast30Topic(rpc,accountId,row.local); setSaved(prev=>new Set([...prev,row.url])); added(); }
    catch(e) {setAction(message(e));} finally {setSaving(false);}
  }
  const rows:Sample[]=[
    ...((zh && rights && exclusive && sector && sector.expires>Date.now() ? sector.items : [])).map(s=>({
      title:s.title,url:s.url,platform:s.host,date:s.published,signal:'赞同 '+(s.votes ?? '未知')+' · 评论 '+(s.comments ?? '未知'),sector:s})),
    ...(cn ? run?.items ?? [] : []).map(i=>({title:i.title,url:i.url,platform:/bing|必应/i.test(i.whyRelevant.split('：')[0]) ? '必应公开搜索' : i.platformLabel,date:i.date,signal:[i.engagementText,i.whyRelevant].filter(Boolean).join(' · '),local:i})),
  ];
  const clusters=groupSamples(rows,[...new Set([used,...terms])]);
  return <section className="tc-paper sd-card" aria-label="赛道热点">
    <h2>赛道热点</h2>
    <p>{[position || track,'按本次检索样本整理线索'].filter(Boolean).join(' · ')}</p>
    <div className="sd-search-row"><input className="sd-search-input" aria-label="赛道热点检索词" maxLength={120} value={query}
      onChange={e=>{edited.current=true;setQuery(e.target.value);}}/>
      <StudioButton primary disabled={busy || (!zh && !cn) || !query.trim()} onClick={()=>void refresh()}>{busy?'更新中…':'更新热点'}</StudioButton></div>
    {terms.length>0 && <div className="tc-actions">{terms.slice(0,8).map(term=><button type="button" className="tc-v33-chip" key={term} onClick={()=>{edited.current=true;setQuery(term);}}>{term}</button>)}</div>}
    <fieldset className="tc-track-sources"><legend>发现来源</legend>
      <label><input type="checkbox" checked={zh} disabled={busy} onChange={e=>{setZh(e.target.checked);setSector(undefined);}}/>知乎 API</label>{' '}
      <label><input type="checkbox" checked={cn} disabled={busy} onChange={e=>{setCn(e.target.checked);setRun(undefined);setCnStatus('');}}/>last30days-cn</label>
      {zh && <p role="status">知乎 API · {zhStatus}</p>}
      {zh && configured && profile && <><label><input type="checkbox" checked={exclusive} onChange={e=>{setExclusive(e.target.checked);if(!e.target.checked)withdrawConsent();}}/>此开发账号仅有一组适用免费额度，本次由本宿主独占（含其他密钥和客户端）</label>{' '}
        <label><input type="checkbox" checked={rights} onChange={e=>{setRights(e.target.checked);if(!e.target.checked)withdrawConsent();}}/>当前账号协议允许本次在工作台临时展示标题和摘要</label></>}
      {cn && cnStatus && <p role="status">last30days-cn · {cnStatus}</p>}
      {cn && run && <details><summary>各平台返回情况</summary>{run.platformStatuses.map(s=><p key={s.platform}>{s.label} · {s.error || (s.itemCount ? s.itemCount+' 条' : '返回 0 条，工具未报告原因')}</p>)}</details>}
    </fieldset>
    {action && <p role="alert">{action}</p>}
    {clusters.map(items=>{
      const row=items[0], platforms=[...new Set(items.map(i=>i.platform))];
      const excerpt=(row.sector?.summary || row.local?.snippet || '').trim();
      const keywords=terms.filter(t=>items.some(i=>i.title.includes(t))).slice(0,3);
      const angle=platforms.length>1 ? '可对照'+platforms.join('与')+'对同一话题的报道。' :
        keywords.length ? '与账号关注的「'+keywords.join('、')+'」相关。' : '与本次检索词「'+used+'」相关。';
      return <article key={row.url} className="sd-clue-card"><h3 className="sd-clue-title">{row.title}</h3>
        <p className="sd-clue-snippet">{platforms.join('、')} · {angle}{excerpt && ' '+excerpt.slice(0,90)+(excerpt.length>90?'…':'')}</p>
        <details><summary>查看相关内容（{items.length}）</summary>{items.map(i=><p key={i.url}><a href={i.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{i.title}</a> · {i.platform} · {i.date || '发布时间未知'} · {i.signal || '互动未知'}</p>)}</details>
        <div className="tc-actions">{row.sector ? <SectorResultActions rpc={rpc} accountId={accountId} row={row.sector} onTopicCreated={added}
          remove={()=>setSector(prev=>prev && {...prev,items:prev.items.filter(s=>s.url!==row.url)})}/> :
          <StudioButton disabled={saving || saved.has(row.url)} onClick={()=>void save(row)}>{saved.has(row.url)?'已加入选题池':'加入选题池'}</StudioButton>}
        <StudioButton onClick={()=>compose(row.sector ? used : row.title)}>{row.sector ? '用检索词进入创作' : '直接进入创作'}</StudioButton></div>
      </article>;
    })}
  </section>;
}
