import { sameTopicRef, type TopicCard, type TopicRef, type TopicSources } from '@/shared/topic-center';
import type { WewriteRpc } from '../lib/rpc';

export const origins = { reader: '读者问题', editor: '编辑手记', peer: '同行研究', library: '资料库' };
export const categories = { own: '自有资料', peer: '同行研究', evidence: '权威证据', original: '原创作品', method: '方法资料' };
export type TopicAction = 'create' | 'edit' | 'review' | 'withdraw';
export type TopicCatalog = TopicSources;
export type TopicBoard = { cards: TopicCard[]; catalog: TopicCatalog };
export type TopicScope = { accountId: string; rpc: WewriteRpc };
export type TopicDraft = {
  id: string; revision: number; fields: TopicCard['fields']; refs: TopicRef[]; titleSourceId: string | null;
  evidence: string; difference: string; medicalReview: boolean; checked: boolean;
  // Keep provenance after deselection too. A derived note may already have been copied into another field.
  dependencies: TopicRef[]; staleIds?: string[]; sourceChanged?: boolean;
};

export function startDraft(action: TopicAction, id: string, card: TopicCard | undefined, board: TopicBoard): TopicDraft {
  const dependencies = card?.refs.filter(source => source.status === 'current').map(source => source.ref) ?? [];
  if (action === 'review' && card) {
    const related = new Set(card.related.map(other => other.id));
    for (const other of board.cards.filter(other => related.has(other.id)))
      dependencies.push(...other.refs.filter(source => source.status === 'current').map(source => source.ref));
  }
  return {
    id, revision: card?.revision ?? 0,
    fields: card?.fields ?? { title: '', readers: '', angle: '', origin: 'reader', columnId: '', format: '', medical: false },
    refs: card?.refs.map(source => source.ref) ?? [], titleSourceId: card?.titleSourceId ?? null,
    evidence: card?.review?.evidence ?? '', difference: card?.review?.difference ?? '',
    checked: false, medicalReview: false, dependencies,
  };
}

// Unsaved input stays in this connection's memory and is restored only after a fresh authorized read.
const accountsByConnection = new WeakMap<WewriteRpc, Map<string, Map<string, TopicDraft>>>();
export function topicDrafts({ rpc, accountId }: TopicScope) {
  let accounts = accountsByConnection.get(rpc);
  if (!accounts) { accounts = new Map(); accountsByConnection.set(rpc, accounts); }
  let drafts = accounts.get(accountId);
  if (!drafts) { drafts = new Map(); accounts.set(accountId, drafts); }
  return drafts;
}

export function purgeSourceDrafts(scope: TopicScope, catalog: TopicSources) {
  const options = new Map(catalog.items.map(source => [source.ref.id, source.ref]));
  const stale = new Set(catalog.unavailable?.filter(source => source.status === 'stale').map(source => source.id));
  const drafts = topicDrafts(scope);
  for (const [key, draft] of drafts) {
    const outdated = draft.dependencies.filter(ref => {
      const latest = options.get(ref.id);
      return !latest || !sameTopicRef(ref, latest);
    });
    const staleIds = draft.staleIds ?? [];
    const watched = [...outdated.map(ref => ref.id), ...staleIds];
    if (watched.some(id => !options.has(id) && !stale.has(id))) {
      drafts.delete(key);
      continue;
    }
    if (!outdated.length && !staleIds.some(id => options.has(id))) continue;
    const affected = new Set(outdated.map(ref => ref.id));
    const clearTitle = !!draft.titleSourceId && affected.has(draft.titleSourceId);
    drafts.set(key, { ...draft, sourceChanged: true, fields: clearTitle ? { ...draft.fields, title: '' } : draft.fields,
      titleSourceId: clearTitle ? null : draft.titleSourceId, evidence: '', difference: '', checked: false, medicalReview: false,
      dependencies: [...draft.dependencies.filter(ref => !affected.has(ref.id)), ...watched.flatMap(id => options.get(id) ?? [])],
      staleIds: watched.filter(id => !options.has(id)) });
  }
}
