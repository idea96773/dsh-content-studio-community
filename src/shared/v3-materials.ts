import { z } from 'zod';
import { libraryRights, type LibraryDetail, type LibraryRights } from './library';

// These are the same half-open UTF-16 offsets used by browser text selections.
const range = z.strictObject({
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
}).refine(value => value.from < value.to, '选段结束位置须大于开始位置');
const version = z.number().int().positive();
const id = z.uuid();
export const v3MaterialInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum(['paste', 'markdown']), id, version,
    label: z.string().trim().min(1).max(256), text: z.string().min(1).max(2 * 1024 * 1024),
    rights: libraryRights, range: range.optional(),
  }),
  z.strictObject({ kind: z.literal('library'), id, version, range: range.optional() }),
  z.strictObject({ kind: z.literal('topic'), id, revision: version }),
]);
export const v3MaterialInputs = z.array(v3MaterialInput).max(100);
export type V3MaterialInput = z.infer<typeof v3MaterialInput>;
export interface V3ResolvedMaterial {
  order: number;
  kind: V3MaterialInput['kind'];
  id: string;
  version: number;
  label: string;
  text: string;
  rights: LibraryRights;
  /** SHA-256 of the complete UTF-8 source, before selecting a range. */
  contentHash: string;
  from: number;
  to: number;
  totalChars: number;
  topicId?: string;
  topicRevision?: number;
  paragraph?: number;
  attachments: LibraryDetail['assets'];
}
export interface V3MaterialBundle {
  digest: string;
  materials: V3ResolvedMaterial[];
  /** Sum of selected UTF-16 code units, excluding prompt wrappers. */
  totalChars: number;
}
