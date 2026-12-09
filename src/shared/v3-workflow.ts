import { maxMethodBytes, storedMethods } from './method-pack';
import { z } from 'zod';
import { libraryRights } from './library';
import { AccountId } from './accounts';
import { titleOutput } from './title-lab';
import { v3MaterialInput } from './v3-materials';

const scope = z.strictObject({account_id: AccountId});
const session = scope.extend({sessionId: z.uuid()});
const revision = z.int().nonnegative();
const edit = session.extend({revision});
const request = edit.extend({requestId:z.uuid()});
const voice = z.enum(['none','shen-neutral','laogu-patient']);
export type V3VoiceMode = z.infer<typeof voice>;
const persona = z.enum(['default', ...voice.options]);
const selection = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('candidate'),candidateId:z.string().min(1).max(200)}),
  z.strictObject({kind:z.literal('custom'),title:z.string().trim().min(1).max(300),promise:z.string().trim().max(3000).optional()}),
]);
const topic = z.string().trim().max(4000);
const materials = z.array(v3MaterialInput).max(100);
const draftFields = z.strictObject({
  entry:z.enum(['materials','title']),topic,materials,
  selectedCandidateId:z.string().max(200),editedTitle:z.string().max(300),editedPromise:z.string().max(3000),
  directTitle:z.string().max(300),directPromise:z.string().max(3000),personaChoice:persona,
});
export type V3DraftFields = z.infer<typeof draftFields>;
export const v3Draft = session.extend({baseRevision:revision,draftRevision:revision,fields:draftFields,updatedAt:z.iso.datetime()});
export interface V3SessionSummary {
  sessionId:string; topic:string; entry:'materials'|'title'; materialCount:number; candidateCount:number; updatedAt:string;
}

export const v3Commands = {
  'v3/sessions/list':scope,
  'v3/sessions/saveDraft':v3Draft.omit({updatedAt:true}),
  'v3/prepare':edit.extend({topic,materials}),
  'v3/read':session,
  'v3/restrictMaterial':edit.extend({materialId:z.uuid(),rights:libraryRights}),
  'v3/titles':request,
  'v3/write':request.extend({selection,persona:persona.default('default')}),
  'v3/persona/read':scope,
  'v3/methods/import':scope.extend({revision,json:z.string().min(1).max(maxMethodBytes)}),
  'v3/methods/select':scope.extend({revision,key:z.string().min(1).max(90)}),
  'v3/persona/save':scope.extend({revision,persona:voice}),
} as const;
export type V3Command = keyof typeof v3Commands;
export const v3DefaultPersona = z.strictObject({revision,persona:voice,methods:storedMethods.optional()});
const attempt = z.strictObject({
  requestId:z.uuid(), kind:z.enum(['titles','write']), inputRevision:revision, fingerprint:z.string(),
  status:z.enum(['running','succeeded','failed','interrupted']), startedAt:z.iso.datetime(),
  endedAt:z.iso.datetime().optional(), error:z.string().optional(), provider:z.string(), model:z.string(),
  methodHash:z.string(), methodVersion:z.string(), persona:voice.optional(), title:z.string().optional(),
  promise:z.string().optional(), inputBytes:z.int().nonnegative().optional(),
  usage:z.record(z.string(),z.number().nonnegative()).nullable().optional(),
});
export const v3Session = session.extend({revision,topic,materials,digest:z.string(),titles:titleOutput.optional(),
  attempts:z.array(attempt),articleId:z.string().optional(),updatedAt:z.iso.datetime()});
export type V3Session = z.infer<typeof v3Session>;
export type V3Attempt = z.infer<typeof attempt>;
export type V3Selection = z.infer<typeof selection>;
