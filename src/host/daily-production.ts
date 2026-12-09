import { dailyRecord, dailyCommands, type DailyBatch, type DailyRecord, type DailyMethod, type DailyView } from '../shared/daily-production';
import type { WritingStartItem, WritingStartResult, WritingSummary } from '../shared/writing-brief';
import type { StorageDomainHandle, StorageDomainService } from './platform';

export const dailySpec = {name:'dsh_studio_daily_production',version:1,tables:{accounts:{valueSchema:dailyRecord}}} as const;
export interface DailyWork {
  active(account:string):boolean;
  list(account:string):Promise<WritingSummary[]>;
  start(account:string,item:WritingStartItem):Promise<WritingStartResult>;
  serialize<T>(fn:()=>Promise<T>):Promise<T>;
  warn?(message:string):void;
}
function localDay(date:Date) { return [date.getFullYear(),date.getMonth()+1,date.getDate()].join('-'); }
function slot(date:Date,time:string,dayOffset:number) {
  const [hours,minutes]=time.split(':').map(Number);
  return new Date(date.getFullYear(),date.getMonth(),date.getDate()+dayOffset,hours,minutes);
}
function nextTime(now:Date,time:string,tomorrow=false) {
  const today=slot(now,time,0);
  return (tomorrow || today <= now ? slot(now,time,1) : today).toISOString();
}
function initial(account:string):DailyRecord {
  return {account_id:account,revision:0,settings:{enabled:false,time:'09:00',limit:1,retryFailures:false},
    lastDay:'',nextAt:null,history:[]};
}
function selectItems(rows:WritingSummary[],record:DailyRecord):DailyBatch['items'] {
  const recent = new Map<string,number>();
  record.history.forEach((batch,index)=>batch.items.forEach(i=>recent.set(i.id,index)));
  const eligible = rows.filter(r=>r.usable && r.status==='confirmed' && (!r.attempt ||
    (record.settings.retryFailures && ['failed','interrupted'].includes(r.attempt.status))));
  // Give never-attempted work a chance before repeating an item that failed preflight.
  eligible.sort((a,b)=>(recent.get(a.id)??-1)-(recent.get(b.id)??-1));
  return eligible.slice(0,record.settings.limit).map(r=>({id:r.id,revision:r.revision,status:'reserved',
    ...(r.attempt ? {retryRunId:r.attempt.runId} : {})}));
}
function reason(error: unknown) {
  const text=error instanceof Error ? error.message : String(error);
  return /^(请|随题|选题|任务书|当前|资料|无可重试)/.test(text) ? text.slice(0,200) : '启动失败，请在任务书中核对详情';
}
export class DailyProduction {
  private handle?:Promise<StorageDomainHandle>;
  private timer?:ReturnType<typeof setInterval>;
  private ticking?:Promise<void>;
  private stopped=false;
  constructor(private readonly domains:StorageDomainService, private readonly work:DailyWork,
    private readonly now:()=>Date=()=>new Date()) {}
  private async table() {
    if(!this.handle) { this.handle=this.domains.open(dailySpec); void this.handle.catch(()=>{this.handle=undefined;}); }
    return (await this.handle).table('accounts');
  }
  private async record(account:string) {
    const raw=(await this.table()).get(account);
    const record=dailyRecord.parse(raw ?? initial(account));
    if(record.account_id!==account)throw Error('每日生产记录归属异常');
    return record;
  }
  private async put(record:DailyRecord) { await (await this.table()).put(record.account_id,dailyRecord.parse(record)); }
  async command(method:DailyMethod,raw:unknown):Promise<DailyView> {
    const input=dailyCommands[method].parse(raw);
    const record=await this.record(input.account_id);
    if(method==='daily/save') {
      const {settings,revision}=dailyCommands[method].parse(raw);
      if(JSON.stringify(settings)!==JSON.stringify(record.settings)) {
        if(record.revision!==revision)throw Error('每日生产设置已被更新，请刷新并核对');
        const now=this.now();
        if(!settings.enabled) {
          record.nextAt=null;
          const batch=record.history.at(-1);
          if(batch && !batch.finishedAt) {
            batch.items.filter(i=>i.status==='reserved').forEach(i=>{i.status='skipped';});
            batch.finishedAt=now.toISOString(); batch.message='已关闭，剩余任务停止启动';
          }
        } else if(!record.settings.enabled || settings.time!==record.settings.time) {
          record.nextAt=nextTime(now,settings.time,record.lastDay===localDay(now));
        }
        record.revision++; record.settings=settings; await this.put(record);
      }
    }
    return {...record,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone};
  }
  private async dispatch(account:string) {
    if(this.stopped || !this.work.active(account))return;
    const record=await this.record(account);
    if(!record.settings.enabled || !record.nextAt)return;
    const now=this.now(),day=localDay(now);
    let batch=record.history.at(-1);
    if(!batch || batch.finishedAt) {
      if(Date.parse(record.nextAt)>now.getTime())return;
      if(record.lastDay===day) { record.nextAt=nextTime(now,record.settings.time,true); await this.put(record);return; }
      // Coalesce multiple missed calendar days; the catch-up consumes the current local day's allowance.
      const latest=slot(now,record.settings.time,0);
      const scheduledAt=(latest>now ? slot(now,record.settings.time,-1) : latest).toISOString();
      batch={scheduledAt,startedAt:now.toISOString(),finishedAt:null,late:now.getTime()-Date.parse(record.nextAt)>60_000,items:[],message:''};
      try { batch.items=selectItems(await this.work.list(account),record); }
      catch(e) { batch.message=reason(e); }
      record.history=[...record.history.slice(-29),batch];
      record.lastDay=day;
      await this.put(record); // Durable reservation before the first paid side effect.
    }
    for(const entry of batch.items) {
      if(entry.status!=='reserved')continue;
      if(this.stopped)return;
      try {
        const result=await this.work.start(account,{id:entry.id,revision:entry.revision,
          ...(entry.retryRunId ? {retryRunId:entry.retryRunId} : {})});
        if(!result.attempt || result.error)throw Error(result.error ?? '任务书启动失败');
        entry.runId=result.attempt.runId;
        entry.status=['failed','interrupted','cancelled'].includes(result.attempt.status) ? 'failed' : 'submitted';
        if(entry.status==='failed')entry.message='该次运行已结束，请在任务书中查看原因';
      } catch(e) { entry.status='failed';entry.message=reason(e); }
      await this.put(record);
    }
    const end=this.now();
    batch.finishedAt=end.toISOString();
    if(!batch.message && !batch.items.length)batch.message='没有可启动的已确认任务书';
    record.lastDay=localDay(end); record.nextAt=nextTime(end,record.settings.time,true);
    await this.put(record);
  }
  async tick() {
    if(this.stopped)return;
    if(!this.ticking) this.ticking=(async()=>{
      for(const account of [...(await this.table()).keys()]) {
        if(this.stopped)break;
        try { await this.work.serialize(()=>this.dispatch(account)); }
        catch { this.work.warn?.('每日生产有记录待重试，下次检查将继续。'); }
      }
    })().finally(()=>{this.ticking=undefined;});
    await this.ticking;
  }
  start(intervalMs:number) {
    if(this.timer || this.stopped)return;
    const poll=()=>void this.tick().catch(()=>this.work.warn?.('每日生产暂时无法读取设置，将在下一轮重试。'));
    this.timer=setInterval(poll,intervalMs); this.timer.unref(); poll();
  }
  async close() {
    this.stopped=true;clearInterval(this.timer);await this.ticking?.catch(()=>undefined);
    if(this.handle)await (await this.handle).close();
  }
}
