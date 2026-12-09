/** An editor copy belongs to exactly one immutable library revision in its account domain. */
export function libraryArticleId(id: string, version: number, copy = 1) {
  return 'art_library_' + id + '_v' + version + (copy === 1 ? '' : '_c' + copy);
}

export function libraryArticleSource(articleId: string) {
  const match = /^art_library_([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})_v([1-9]\d*)(?:_c[1-9]\d*)?$/i.exec(articleId);
  return match ? { id: match[1], version: Number(match[2]) } : undefined;
}
