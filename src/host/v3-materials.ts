import { createHash } from 'node:crypto';
import { AccountId } from '../shared/accounts';
import type { LibraryDetail, LibraryRights } from '../shared/library';
import type { TopicCard, TopicSourceView } from '../shared/topic-center';
import { v3MaterialInputs, type V3MaterialInput, type V3MaterialBundle, type V3ResolvedMaterial } from '../shared/v3-materials';
import { peerSnapshot } from './peer-research';
import type { ArticlePurpose } from './writing-brief-runs';

interface MaterialAccess {
  readLibrary(account: string, id: string, version: number): Promise<LibraryDetail>;
  readTopic(account: string, id: string): Promise<TopicCard>;
  allowed(account: string, rights: LibraryRights, purpose: ArticlePurpose, provider?: string): Promise<boolean>;
}

const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const purposeNames: Record<ArticlePurpose, string> = {
  local: '本机使用', generation: '模型写作', model: '模型引用', deliver: '对外交付', visual: '配图排版', image: '图像模型',
};
type Range = {from: number; to: number};
type Origin = Pick<V3ResolvedMaterial, 'id' | 'version' | 'kind' | 'label' | 'rights'> &
  Partial<Pick<V3ResolvedMaterial, 'attachments' | 'topicId' | 'topicRevision' | 'paragraph'>>;

function material(order: number, source: Origin, fullText: string, range?: Range): V3ResolvedMaterial {
  const { from, to } = range ?? {from:0, to:fullText.length};
  const bisectsPair = (offset: number) => offset > 0 && offset < fullText.length
    && /[\uD800-\uDBFF]/u.test(fullText[offset - 1]) && /[\uDC00-\uDFFF]/u.test(fullText[offset]);
  if (to > fullText.length || bisectsPair(from) || bisectsPair(to))
    throw Error(`《${source.label}》选段 [${from}, ${to}) 超出有效字符边界，全文长度 ${fullText.length}`);
  const text = fullText.slice(from, to);
  if (!text.trim()) throw Error(`《${source.label}》缺少可用正文，请核对素材或选段`);
  return { ...source, order, text, from, to, totalChars: fullText.length,
    contentHash: hash(fullText), attachments: source.attachments ?? [] };
}

// Match the existing peer note's numbered block in the immutable manuscript. Marked normalises CRLF.
function paragraphRange(detail: LibraryDetail, view: TopicSourceView): Range | undefined {
  const number = view.ref.paragraph;
  if (number === null) return undefined;
  const snapshot = peerSnapshot(detail);
  if (snapshot.sourceName !== view.sourceName || snapshot.relativePath !== view.relativePath || !snapshot.paragraphs[number - 1])
    throw Error('同行笔记的段落定位已变化，请重新核对');
  const normalized = detail.text.replace(/\r\n?/gu, '\n');
  let from = 0, to = 0;
  for (let i = 0; i < number; i++) {
    const block = snapshot.paragraphs[i].text.replace(/\r\n?/gu, '\n');
    from = normalized.indexOf(block, to);
    if (from < 0) throw Error('无法在当前版本定位同行笔记段落');
    to = from + block.length;
  }
  if (normalized.length === detail.text.length) return {from, to};
  let position = 0, originalFrom = 0;
  for (let offset = 0; offset <= detail.text.length; offset++, position++) {
    if (position === from) originalFrom = offset;
    if (position === to) return {from:originalFrom, to:offset};
    if (detail.text[offset] === '\r' && detail.text[offset + 1] === '\n') offset++;
  }
  throw Error('无法在当前版本定位同行笔记段落');
}

function topicRights(linked: V3ResolvedMaterial[]): LibraryRights {
  // The card itself contains the account editor's instructions. Every linked source also governs its use.
  const all = (key: keyof LibraryRights) => linked.every(row => row.rights[key] === true);
  return {local:all('local'), quote:all('quote'), visual:all('visual'),
    openai:all('openai'), deepseek:all('deepseek'), youchuang:all('youchuang')};
}

export async function resolveV3Materials(access: MaterialAccess, account: string, inputs: readonly V3MaterialInput[],
  purpose: ArticlePurpose = 'local', provider?: string): Promise<V3MaterialBundle> {
  AccountId.parse(account);
  const materials: V3ResolvedMaterial[] = [];
  const inlineVersions = new Map<string,string>();

  async function authorize(label: string, rights: LibraryRights) {
    if (!await access.allowed(account, rights, purpose, provider))
      throw Error(`《${label}》未授权${purposeNames[purpose]}${provider ? '（' + provider + '）' : ''}，请核对授权或移除此素材`);
  }
  async function library(id: string, version: number, order: number, range?: Range, topic?: TopicCard, view?: TopicSourceView) {
    const detail = await access.readLibrary(account, id, version);
    if (detail.id !== id || detail.version !== version || detail.latestVersion !== version ||
      (view && (view.status !== 'current' || view.ref.libraryRevision !== detail.revision)))
      throw Error(`资料 ${id} 的版本或授权已变化，请重新选择`);
    await authorize(detail.title, detail.rights);
    const selected = view ? paragraphRange(detail, view) : range;
    return material(order, {kind:'library', id, version, label:detail.title, rights:detail.rights, attachments:detail.assets,
      ...(topic && {topicId:topic.id, topicRevision:topic.revision}),
      ...(view?.ref.paragraph && {paragraph:view.ref.paragraph})}, detail.text, selected);
  }

  for (const input of v3MaterialInputs.parse(inputs)) {
    if (input.kind === 'library') {
      materials.push(await library(input.id, input.version, materials.length + 1, input.range));
    } else if (input.kind === 'topic') {
      const topic = await access.readTopic(account, input.id);
      if (topic.account_id !== account || topic.id !== input.id || topic.revision !== input.revision)
        throw Error('选题归属或修订已变化，请重新选择选题');
      const linked: V3ResolvedMaterial[] = [];
      for (const view of topic.refs) {
        if (view.status !== 'current') throw Error(`选题关联资料 ${view.ref.id} 的版本或授权已变化，请重新核对`);
        linked.push(await library(view.ref.id, view.ref.version, materials.length + linked.length + 2, undefined, topic, view));
      }
      const rights = topicRights(linked);
      await authorize(topic.fields.title, rights);
      const { title, angle, readers, format, medical } = topic.fields;
      const content = [title, angle && '切入角度：' + angle, readers && '目标读者：' + readers,
        format && '内容形式：' + format, medical && '涉及医学事实，需核对来源。',
        topic.review?.evidence && '适用范围：' + topic.review.evidence,
        topic.review?.difference && '选题区别：' + topic.review.difference].filter(Boolean).join('\n');
      materials.push(material(materials.length + 1, {kind:'topic', id:topic.id, version:topic.revision,
        label:title, rights}, content), ...linked);
    } else {
      await authorize(input.label, input.rights);
      const row = material(materials.length + 1, {kind:input.kind, id:input.id, version:input.version,
        label:input.label, rights:input.rights}, input.text, input.range);
      const key = input.id + '.' + input.version;
      const identity = JSON.stringify([row.kind, row.contentHash, row.label, row.rights]);
      if (inlineVersions.has(key) && inlineVersions.get(key) !== identity)
        throw Error(`《${row.label}》与同一素材版本的内容或授权不一致`);
      inlineVersions.set(key, identity);
      materials.push(row);
    }
  }
  // Permissions are checked for each operation. Change of purpose alone does not invalidate the content identity.
  const provenance = materials.map(row => [row.order, row.kind, row.id, row.version, row.label,
    row.contentHash, row.from, row.to, row.topicId, row.topicRevision, row.paragraph,
    row.attachments.map(asset => [asset.relativePath, asset.hash, asset.mime])]);
  return {materials, digest:hash(JSON.stringify([1, account, provenance])),
    totalChars:materials.reduce((sum, row) => sum + row.text.length, 0)};
}
