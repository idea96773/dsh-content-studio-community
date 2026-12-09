import { z } from 'zod';
import { AccountId } from './accounts';

export const skillName = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const scope=z.strictObject({account_id:AccountId});
const update=scope.extend({revision:z.number().int().nonnegative(),name:skillName});
export const skillCommands={
  'skills/list':scope,
  'skills/inspect':scope.extend({name:skillName,version:z.enum(['account','installed']).optional()}),
  'skills/import':update.extend({instructions:z.string().min(1).max(65000).optional(),hash:z.string().regex(/^[0-9a-f]{64}$/)}),
  'skills/enable':update.extend({enabled:z.boolean()}),
};
export interface SkillChange { at: string; action: 'import'|'enable'|'disable'; hash: string; }
export interface SkillEntry { history:SkillChange[]; name:string; role:'writing'|'reference'; description:string; installed:string|null; pinned:string|null; enabled:boolean; updatedAt:string|null; }
export interface SkillCatalog {revision:number;items:SkillEntry[]}
export interface SkillInspection {name:string;instructions:string;hash:string;origin:'installed'|'account'}
