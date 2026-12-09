import type { PeerDetail, PeerNote, PeerSource, PeerStatus } from '@/shared/peer-research';
import type { WewriteRpc } from '../lib/rpc';

export const statusLabels: Record<PeerStatus, string> = {
  pending: '待研究', reviewed: '已记录', stale: '待复查', restricted: '使用受限',
};
export type PeerScope = { rpc: WewriteRpc; accountId: string };
export type EditKind = 'source' | 'note';
export const noteLabels = {
  question: '读者想解决的问题', angle: '标题切口', opening: '开篇', middle: '展开',
  ending: '收束', visual: '视觉用法', verify: '独立写作前还需查证什么',
} as const;
export const blankNote: PeerNote = {
  question: '', angle: '', opening: '', middle: '', ending: '', visual: '', tags: [], verify: '',
};
type EditGuard = Pick<PeerDetail, 'revision' | 'libraryRevision' | 'version'>;
export function guardOf(detail: PeerDetail): EditGuard {
  return { revision: detail.revision, libraryRevision: detail.libraryRevision, version: detail.version };
}
export function requiresReview(guard: EditGuard, detail: PeerDetail) {
  return guard.revision !== detail.revision || guard.libraryRevision !== detail.libraryRevision || guard.version !== detail.version;
}
export type PeerDraft = {
  kind: EditKind; guard: EditGuard; source: PeerSource; note: PeerNote; tagInput: string; paragraph: number;
};
export function newDraft(kind: EditKind, detail: PeerDetail): PeerDraft {
  const note = detail.note ?? blankNote;
  return {
    kind, guard: guardOf(detail), source: detail.source ?? { publisher: '', date: '', url: '' },
    note, tagInput: note.tags.join('、'),
    paragraph: detail.anchor?.version === detail.version ? detail.anchor.paragraph : 1,
  };
}
// Drafts live only in this connection and are reopened after a fresh, authorized detail read.
const connections = new WeakMap<WewriteRpc, Map<string, PeerDraft>>();
export function draftsFor(rpc: WewriteRpc) {
  let drafts = connections.get(rpc);
  if (!drafts) { drafts = new Map(); connections.set(rpc, drafts); }
  return drafts;
}
export function draftKey(accountId: string, id: string, kind: EditKind) {
  return [accountId, id, kind].join('/');
}
export function forgetDrafts({ rpc, accountId }: PeerScope, id: string) {
  for (const kind of ['source', 'note'] as const) draftsFor(rpc).delete(draftKey(accountId, id, kind));
}
