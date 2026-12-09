import type { LibraryItem } from '../shared/library';
import { sameTopicRef, type TopicRef, type TopicSourceOption, type TopicSourceView } from '../shared/topic-center';
import type { LibraryStore } from './library-store';
import { peerSnapshot, type PeerResearchStore } from './peer-research';

type Notes = Awaited<ReturnType<PeerResearchStore['topicNotes']>>;

/** Request-local projection under the account lock. Only opening a card or confirming it reads bodies. */
export class TopicMaterials {
  private readonly byId: Map<string, LibraryItem>;
  readonly unavailable: { id: string; status: 'stale' | 'restricted' }[] = [];
  readonly options = new Map<string, TopicSourceOption>();
  constructor(
    private readonly account: string,
    private readonly library: LibraryStore,
    items: LibraryItem[],
    private readonly notes: Notes,
  ) {
    this.byId = new Map(items.map(item => [item.id, item]));
    for (const item of items) {
      if (!item.latestVersion) continue;
      if (!item.rights.local) {
        this.unavailable.push({ id: item.id, status: 'restricted' });
        continue;
      }
      const note = notes.get(item.id);
      if (item.category === 'peer' && !note) {
        this.unavailable.push({ id: item.id, status: 'stale' });
        continue;
      }
      this.options.set(item.id, {
        category: item.category, title: item.title, question: note?.question ?? '',
        ref: { id: item.id, version: item.latestVersion, libraryRevision: item.revision,
          peerRevision: note?.revision ?? null, paragraph: note?.paragraph ?? null },
      });
    }
  }

  view(ref: TopicRef): TopicSourceView {
    const item = this.byId.get(ref.id);
    const option = this.options.get(ref.id);
    const category = item?.category ?? (ref.peerRevision ? 'peer' : 'original');
    const blank = { ref, category, title: '', question: '', excerpt: '', sourceName: '', relativePath: '' };
    if (!item?.rights.local || !item.latestVersion) return { ...blank, status: 'restricted' };
    if (!option || !sameTopicRef(ref, option.ref)) return { ...blank, status: 'stale' };
    const note = this.notes.get(ref.id);
    const source = item.sources.find(row => row.version === ref.version);
    return { ...option, ref, status: 'current', excerpt: '',
      sourceName: note?.sourceName ?? source?.name ?? '', relativePath: note?.relativePath ?? source?.path ?? '' };
  }

  async withExcerpt(view: TopicSourceView): Promise<TopicSourceView> {
    if (view.status !== 'current') return view;
    const { id, version, paragraph } = view.ref;
    const detail = await this.library.read(this.account, id, version);
    const location = detail.versions.find(row => row.version === version);
    if (!location) throw Error('资料正文版本缺失，请重新核对');
    let text = detail.text;
    if (paragraph !== null) {
      const block = peerSnapshot(detail).paragraphs[paragraph - 1];
      if (!block || location.sourceName !== view.sourceName || location.relativePath !== view.relativePath)
        throw Error('同行笔记的段落定位已变化，请重新核对');
      text = block.text;
    }
    return { ...view, sourceName: location.sourceName, relativePath: location.relativePath,
      excerpt: text.trim().slice(0, 1500) };
  }
}
