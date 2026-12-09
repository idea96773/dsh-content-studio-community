import type { V3DraftFields } from '@/shared/v3-workflow';
import type { WewriteRpc } from '../../lib/rpc';

// A route change can precede the debounce. Wait for the host acknowledgement
// before reading the next list, including saves started during unmount.
const pending = new Set<SessionDraftWriter>();
export async function flushSessionDrafts(account:string,id?:string) {
  await Promise.all([...pending].filter(writer=>writer.account===account && (!id || writer.id===id)).map(writer=>writer.flush()));
}
export class SessionDraftWriter {
  revision = 0;
  private latest?: {baseRevision:number; fields:V3DraftFields};
  private running?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(readonly account:string, readonly id:string, private rpc:WewriteRpc, private saved:(value:boolean)=>void) {}

  get unsaved(){return !!this.latest || !!this.running;}

  schedule(baseRevision:number, fields:V3DraftFields, failed:(error:unknown)=>void) {
    this.latest={baseRevision,fields};
    this.saved(false);
    pending.add(this);
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{void this.flush().catch(failed);},350);
  }
  flush():Promise<void> {
    clearTimeout(this.timer);
    if(this.running)return this.running;
    if(!this.latest)return Promise.resolve();
    this.running=this.drain().finally(()=>{
      this.running=undefined;
      pending.delete(this);
    });
    return this.running;
  }
  private async drain() {
    while(this.latest){
      const snapshot=this.latest;
      this.latest=undefined;
      try {
        const result=await this.rpc.call<{draftRevision:number}>('v3/sessions/saveDraft',{
          account_id:this.account,sessionId:this.id,draftRevision:this.revision,...snapshot,
        });
        this.revision=result.draftRevision;
      } catch(error){
        this.latest ??= snapshot;
        throw error;
      }
    }
    this.saved(true);
  }
}
