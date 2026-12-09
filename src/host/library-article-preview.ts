import path from 'node:path';
import type { ConvertInput } from '../render/convert';
import { renderArticleImages, type CheckExportImages, type GeneratedImages } from './article-images';
import { imageTypes } from './library-markdown';
import type { LibraryStore } from './library-store';


export type { CheckExportImages } from './article-images';
const safeTypes = new Set(Object.values(imageTypes));

/** Only paths in the pinned snapshot can resolve. No disk access or network fallback. */
export async function libraryArticlePreview(store: LibraryStore, account: string, source: {id:string; version:number},
  markdown: string, theme: string, layout: Pick<ConvertInput, 'title' | 'brand' | 'digest' | 'fontSize' | 'lineHeight'> = {},
  checkExportImages?: CheckExportImages, generated?: GeneratedImages, visualAllowed?: boolean, metadataOnly = false) {
  const {detail, image} = await store.snapshotRenderer(account, source.id, source.version);
  const file = detail.versions.find(row => row.version === source.version)!;
  const relativeTo = path.posix.dirname(file.relativePath.replaceAll('\\', '/'));
  const attachments = new Map(detail.assets.map(asset => [asset.relativePath.replaceAll('\\', '/'), asset]));
  return renderArticleImages({...layout, markdown, theme}, {
    generated, metadataOnly, visualAllowed: visualAllowed ?? (detail.rights.visual && detail.rights.quote && detail.latestVersion === source.version),
    library(reference) {
      let name: string;
      try { name = decodeURIComponent(reference.replaceAll('&amp;', '&').split(/[?#]/, 1)[0]).replaceAll('\\', '/'); }
      catch { return undefined; }
      if (!name || /^(?:\/|[a-z][\w+.\-]*:)/i.test(name)) return undefined;
      const relativePath = path.posix.join(relativeTo, name);
      const asset = attachments.get(relativePath) ?? (/\.(?:pdf|docx|xlsx)$/i.test(file.relativePath)
        ? attachments.get(path.posix.join(file.relativePath + '!', name)) : undefined);
      return asset && safeTypes.has(asset.mime)
        ? {key: asset.hash, read: async () => ({mime: asset.mime, base64: await image(asset.hash)})} : undefined;
    },
  }, checkExportImages);
}
