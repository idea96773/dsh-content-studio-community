import type { ManuscriptHistory, ManuscriptRevision } from '../shared/manuscript-history';
import type { ArticleRecord } from './domain';
import { WewriteServiceError } from './service-errors';

type StoredRevision = NonNullable<ArticleRecord['manuscriptVersions']>[number];
type ManuscriptFields = Pick<ManuscriptRevision, 'title' | 'digest' | 'theme' | 'markdown'>;

export function nextArticleTimestamp(nowIso: string, previousUpdatedAt?: string): string {
  const previous = Date.parse(previousUpdatedAt ?? '');
  return Date.parse(nowIso) <= previous ? new Date(previous + 1).toISOString() : nowIso;
}

export function checkArticleTimestamp(article: ArticleRecord | undefined, expected?: string): void {
  if (expected !== undefined && article?.updatedAt !== expected) {
    throw new WewriteServiceError('article-version-conflict', '母稿已更新，请重新读取并比较版本后再保存。');
  }
}

export function manuscriptFields(revision: ManuscriptFields): ManuscriptFields {
  const { title, digest, theme, markdown } = revision;
  return { title, digest, theme, markdown };
}

export function sameManuscript(a: ManuscriptFields, b: ManuscriptFields): boolean {
  return a.title === b.title && a.digest === b.digest && a.theme === b.theme && a.markdown === b.markdown;
}

export function revisionRuns(revision: StoredRevision): (string | undefined)[] {
  return [revision.runId, ...(revision.inheritedRuns ?? []).map(id => id ?? undefined)];
}

function snapshot(article: ArticleRecord, number: number, kind: ManuscriptRevision['kind'], source?: StoredRevision, editSession?: string): StoredRevision {
  const inheritedRuns = source ? revisionRuns(source).filter(id => id !== article.lastRunId).map(id => id ?? null) : [];
  return {
    ...manuscriptFields(article), number, kind, at: article.updatedAt, signed: false,
    ...(article.lastRunId ? { runId: article.lastRunId } : {}),
    ...(inheritedRuns.length ? { inheritedRuns } : {}),
    ...(editSession ? { editSession } : {}),
  };
}

export function articleVersionsForWrite(article: ArticleRecord): StoredRevision[] {
  const versions = article.manuscriptVersions ?? [];
  const latest = versions.at(-1);
  // Legacy records may have been rewritten by an older host that did not maintain revisions.
  if (!latest || latest.runId !== article.lastRunId || !sameManuscript({...latest,theme:article.theme}, article)) {
    return [...versions, snapshot(article, (latest?.number ?? 0) + 1, 'baseline', latest)];
  }
  return versions;
}

export function recordRevision(article: ArticleRecord, prior: ArticleRecord | undefined, kind: ManuscriptRevision['kind'], editSession?: string, sourceNumber?: number): ArticleRecord {
  const versions = prior ? articleVersionsForWrite(prior) : [];
  const latest = versions.at(-1);
  const coalesce = latest && kind === 'edit' && latest.kind === 'edit' && !latest.signed &&
    Boolean(editSession) && editSession === latest.editSession && latest.runId === article.lastRunId;
  const number = coalesce ? latest.number : (latest?.number ?? 0) + 1;
  // Restores take all four manuscript fields from the selected revision. Bound generation
  // retains title and digest from the previous head, so it also inherits its provenance.
  const source = sourceNumber === undefined ? latest : versions.find(version => version.number === sourceNumber);
  return {
    ...article,
    manuscriptVersions: [...(coalesce ? versions.slice(0, -1) : versions), snapshot(article, number, kind, source, editSession)],
  };
}

export function sealedArticle(article: ArticleRecord,signedVersion?:string): ArticleRecord {
  const versions = articleVersionsForWrite(article);
  const latest = versions[versions.length - 1];
  if (latest.signed && latest.at === (article.contentAt ?? article.updatedAt) && latest.signedVersion===signedVersion) return article;
  // A cover or push update can advance the delivery token without changing manuscript fields.
  // A second signature must retain the snapshot used by the first signature.
  const append = latest.at !== (article.contentAt ?? article.updatedAt);
  const head = append ? snapshot(article, latest.number + 1, 'baseline', latest) : latest;
  return {
    ...article,
    manuscriptVersions: [...(append ? versions : versions.slice(0, -1)), { ...head, signed: true, signedVersion, at: article.contentAt ?? article.updatedAt }],
  };
}

export function articleHistory(article: ArticleRecord, allowedRunIds?: ReadonlySet<string | undefined>): ManuscriptHistory {
  const versions = articleVersionsForWrite(article);
  const accessible = allowedRunIds ?? new Set([article.lastRunId]);
  return {
    updatedAt: article.updatedAt,
    current: versions[versions.length - 1].number,
    versions: versions.filter(version => revisionRuns(version).every(id => accessible.has(id))).map(version => ({
      ...manuscriptFields(version), number: version.number, at: version.at, kind: version.kind, signed: version.signed, ...(version.signedVersion ? {signedVersion:version.signedVersion} : {}),
    })),
  };
}
