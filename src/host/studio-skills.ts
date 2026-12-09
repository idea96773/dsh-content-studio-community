import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AccountId } from '../shared/accounts';
import { skillCommands,skillName,type SkillCatalog,type SkillEntry,type SkillInspection } from '../shared/studio-skills';
import type { StorageDomainHandle, StorageDomainService } from './platform';

const builtins:Record<string,[SkillEntry['role'],string]>={
  'medical-wechat-content':['writing','医疗公众号写作'],
  'article-remix':['writing','已有资料整理与独立改写'],
  'wechat-article-rebuild':['writing','从资料核验到文章重构'],
  'humanizer-zh':['writing','中文表达与行文修订'],
  'medical-content-review':['reference','医学事实与风险审核'],
  'baokuan-title-generator':['reference','标题实验室增强模式'],
  'gzh-design':['reference','公众号多主题排版'],
  'wechat-layout-draft':['reference','版式校验与交付'],
  'medical-article-to-cards':['reference','图文卡片结构和风格'],
};
function description(name:string):[SkillEntry['role'],string]{
  return Object.hasOwn(builtins,name)?builtins[name]:['writing','自定义写作方法'];
}
const changeLog = z.strictObject({at:z.iso.datetime(),action:z.enum(['import','enable','disable']),hash:z.string().regex(/^[a-f0-9]{64}$/)});
const entry=z.strictObject({name:skillName,version:z.string().regex(/^[a-f0-9]{64}$/),instructions:z.string().min(1).max(65000),history:z.array(changeLog).max(64).default([]),enabled:z.boolean(),updatedAt:z.iso.datetime()});
const book=z.strictObject({account_id:AccountId,revision:z.number().int().nonnegative(),items:z.array(entry).max(48)});
export const skillSpec={name:'dsh_studio_skills',version:1,tables:{accounts:{valueSchema:book}}} as const;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
export class StudioSkills {
  private handle?:Promise<StorageDomainHandle>;
  constructor(private domains:StorageDomainService, private readonly root=join(process.env.CODEX_HOME||join(homedir(),'.codex'),'skills')) {}
  private async table(){
    if(!this.handle){this.handle=this.domains.open(skillSpec);void this.handle.catch(()=>{this.handle=undefined;});}
    return (await this.handle).table('accounts');
  }
  private async book(account:string){
    const data=book.parse((await this.table()).get(account)??{account_id:account,revision:0,items:[]});
    if(data.account_id!==account) throw Error('技能配置归属不符');return data;
  }
  private async installed(name:string) {
    if(!Object.hasOwn(builtins,name)) return null;
    try {
      const filename=join(this.root,name,'SKILL.md');
      if((await stat(filename)).size>65000) return null;
      const instructions=await readFile(filename,'utf8');
      return instructions.trim()?{name,instructions,hash:hash(instructions),origin:'installed' as const}:null;
    }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw Error('本机 Skill 原件暂不可读');}
  }
  async execution(account:string){
    return (await this.book(account)).items.filter(item=>item.enabled && description(item.name)[0]==='writing')
      .map(({name,version,instructions})=>({name,version,instructions}));
  }
  async call(method:keyof typeof skillCommands,raw:unknown):Promise<SkillCatalog|SkillInspection>{
    const input=skillCommands[method].parse(raw),data=await this.book(input.account_id);
    if(method!=='skills/list'){
      const input=method==='skills/inspect'?skillCommands['skills/inspect'].parse(raw):method==='skills/import'?skillCommands['skills/import'].parse(raw):skillCommands['skills/enable'].parse(raw);
      const current=data.items.find(item=>item.name===input.name);
      if(method==='skills/inspect'){
        const requested = skillCommands['skills/inspect'].parse(raw).version;
        if (requested === 'account' && !current) throw Error('此账号尚未导入该方法');
        const local=requested === 'account' ? null : await this.installed(input.name);
        if(local)return local;
        if(current)return {name:current.name,instructions:current.instructions,hash:current.version,origin:'account'};
        throw Error('本机未安装这个 Skill，可选择 SKILL.md 导入。');
      }
      const change=method==='skills/enable'?skillCommands['skills/enable'].parse(raw):skillCommands['skills/import'].parse(raw);
      if(change.revision!==data.revision)throw Error('技能列表已更新，请刷新后重试。');
      let changed = false;
      if('enabled' in change){
        const input=change;
        if(!current)throw Error('请先查看原文并导入本账号');
        if(input.enabled && description(input.name)[0]!=='writing')throw Error('该方法由对应专用模块使用');
        if(current.enabled!==input.enabled){
          current.enabled=input.enabled; current.updatedAt=new Date().toISOString(); changed = true;
          current.history.push({at:current.updatedAt,action:input.enabled?'enable':'disable',hash:current.version});
          current.history = current.history.slice(-64);
        }
      }else{
        const input=change;
        const text=input.instructions??(await this.installed(input.name))?.instructions;
        if(!text || hash(text)!==input.hash || !text.trim())throw Error('Skill 原件或预览版本已变化，请重新查看');
        if(!current || current.version!==input.hash){
          const at = new Date().toISOString(); changed = true;
          const history = [...(current?.history ?? []), {at,action:'import' as const,hash:input.hash}].slice(-64);
          const next={name:input.name,version:input.hash,instructions:text,history,enabled:false,updatedAt:at};
          if(current) Object.assign(current,next);else data.items.push(next);
        }
      }
      if(changed){data.revision++;await (await this.table()).put(input.account_id,book.parse(data));}
    }
    const items=await Promise.all([...new Set([...Object.keys(builtins),...data.items.map(item=>item.name)])].map(async(name):Promise<SkillEntry>=>{
      const current=data.items.find(item=>item.name===name),info=description(name);
      return {name,history:current?.history ?? [],role:info[0],description:info[1],installed:(await this.installed(name))?.hash??null,pinned:current?.version??null,enabled:!!current?.enabled,updatedAt:current?.updatedAt??null};
    }));
    return {revision:data.revision,items};
  }
  async close(){if(this.handle)await(await this.handle).close();}
}
