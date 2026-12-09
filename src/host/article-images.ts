import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { convertArticle, type ConvertInput } from '../render/convert';
import { externalImage, manuscriptReferences } from '../shared/manuscript-import';
import type { ArticleImageAsset, ImageFile } from '../shared/article-images';
import type { ImageRecord } from './domain';
import { decodeDocument } from './library-decoder';
import { imageTypes } from './library-markdown';

const safeMimes = new Set(Object.values(imageTypes));
export type CheckExportImages = (stats: { resolved: number; missing: number }) => Promise<void>;
export type ImageBlob = { key: string; read(): Promise<{ mime: string; base64: string } | undefined> };
export type GeneratedImages = ReadonlyMap<string, () => ImageRecord | undefined>;
const verifiedGenerated = new Map<string,string>();
type Source = {
  library?: (ref: string) => ImageBlob | undefined;
  generated?: GeneratedImages;
  visualAllowed?: boolean;
  metadataOnly?: boolean;
};
type Occurrence = { asset: ArticleImageAsset; blob?: ImageBlob; url?: string };

async function readVerifiedImage(blob: ImageBlob, generated: boolean) {
  const data = await blob.read().catch(() => undefined);
  if (!data) return null;
  const bytes = Buffer.from(data.base64, 'base64');
  if (!bytes.length || bytes.toString('base64') !== data.base64) return null;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (generated) {
    let mime = verifiedGenerated.get(sha256);
    if (!mime) {
      const decoded = await decodeDocument('raster', bytes).catch(() => null);
      if (!decoded) return null;
      mime = decoded.mime;
      if (verifiedGenerated.size >= 256) verifiedGenerated.delete(verifiedGenerated.keys().next().value!);
      verifiedGenerated.set(sha256, mime);
    }
    if (mime !== data.mime) return null;
  }
  return {...data, bytes:bytes.length, sha256};
}

export async function renderArticleImages(input: ConvertInput, source: Source = {}, checkImages?: CheckExportImages) {
  const marker = 'studio-img-' + randomUUID() + '-';
  const occurrences: Occurrence[] = [];
  const usedGenerated = new Set<string>();
  const references = source.generated?.size && input.markdown.includes('图片待生成')
    ? manuscriptReferences(input.markdown).references : new Set<string>();
  const unplaced = [...source.generated?.keys() ?? []].filter(id => !references.has(id));
  function resolve(raw: string) {
    const placeholder = raw === '图片待生成' || raw === encodeURIComponent('图片待生成');
    const ref = placeholder ? unplaced.shift() ?? raw : raw;
    const generated = source.generated?.has(ref);
    const external = externalImage(ref);
    const origin = generated || placeholder ? 'generated' : external ? 'external' : source.library ? 'library' : 'attachment';
    let blob: ImageBlob | undefined;
    if (generated) {
      usedGenerated.add(ref);
      const read = source.generated!.get(ref)!;
      blob = { key: 'generated:' + ref, read: async () => {
        const record = read();
        return record && safeMimes.has(record.mime) ? {mime: record.mime, base64: record.base64} : undefined;
      } };
    } else if (!external) blob = source.library?.(ref);
    const asset: ArticleImageAsset = { ref, origin, resolved: false, visualAllowed: source.visualAllowed };
    // Library snapshots are strictly offline. Direct manuscripts may retain a vetted remote URL.
    const url = !source.library ? external : undefined;
    const ordinal = occurrences.push({ asset, blob, url }) - 1;
    return blob ? marker + ordinal : url ?? null;
  }
  let html = convertArticle({ ...input, sourceImage: resolve });
  const tail = [];
  for (const ref of source.generated?.keys() ?? []) {
    if (usedGenerated.has(ref)) continue;
    const url = resolve(ref);
    if (url) tail.push('<p><img alt="正文配图" src="' + url + '" style="max-width:100%;height:auto" /></p>');
  }
  if (tail.length) html = html.replace(/<\/section>$/, tail.join('\n') + '</section>');

  const stats = () => ({
    resolved: occurrences.filter(row => row.blob || row.url).length,
    missing: occurrences.filter(row => !row.blob && !row.url).length,
  });
  await checkImages?.(stats());
  const cache = new Map<string, Awaited<ReturnType<typeof readVerifiedImage>>>();
  let totalBase64EstimateBytes = 0;
  let failed = false;
  for (const row of occurrences) {
    const blob = row.blob;
    if (!blob) continue;
    if (!cache.has(blob.key)) cache.set(blob.key, await readVerifiedImage(blob, row.asset.origin === 'generated'));
    const data = cache.get(blob.key);
    if (!data) { row.blob = undefined; failed = true; continue; }
    totalBase64EstimateBytes += data.base64.length;
    if (!source.metadataOnly && totalBase64EstimateBytes + html.length > 64 * 1024 * 1024) throw Error('此校样内嵌配图超过 64 MiB，请减少配图或拆分长文。');
    Object.assign(row.asset, { resolved: true, bytes: data.bytes, mime: data.mime, sha256: data.sha256 });
    if (!source.metadataOnly) row.url = 'data:' + data.mime + ';base64,' + data.base64;
  }
  if (failed) await checkImages?.(stats());
  html = html.replace(new RegExp('src="' + marker + '(\\d+)"', 'g'), (_, index: string) =>
    occurrences[Number(index)].url ? 'src="' + occurrences[Number(index)].url + '"' : '');
  const imageAssets = occurrences.map(row => row.asset);
  const missingRefs = occurrences.filter(row => !row.asset.resolved && !row.url).map(row => row.asset.ref);
  return {
    html, missingImages: missingRefs.length, imageAssets,
    imageSummary: { totalReferenced: occurrences.length, resolvedCount: imageAssets.filter(asset => asset.resolved).length,
      missingRefs, totalBase64EstimateBytes },
  };
}

// Call only after imagePackage has matched the applied layout's bytes and hash.
export async function publicationBody(articleId: string, ref: string, base64: string,
  reader: Partial<Pick<import('./service').WeWriteService,'readImageRecord'|'wechatVariant'>>, signal?:AbortSignal) {
  const record = reader.readImageRecord?.(ref);
  if (record && reader.wechatVariant) {
    if (record.articleId !== articleId || record.kind !== 'body' || record.base64 !== base64)
      throw Error('配图已变化，请重新应用排版');
    return reader.wechatVariant(record,'wechat-body');
  }
  return decodeDocument('wechat-body',Buffer.from(base64,'base64'),signal);
}

export function imagePackage(html: string, assets: ArticleImageAsset[]): ImageFile[] {
  if (!assets.length) return [];
  if (assets.some(a => !a.resolved || a.visualAllowed !== true)) throw Error('配图包需要每张图片有本地快照和视觉使用授权。');
  const tags = Array.from(html.matchAll(/<img\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi), match => match[0]);
  if (tags.length !== assets.length) throw Error('配图与排版清单不一致，请刷新后再导出。');
  return assets.map((asset, index) => {
    const attributes = Array.from(tags[index].matchAll(/\s([\w-]+)="([^"]*)"/g));
    const src = attributes.find(([, name]) => name === 'src')?.[2] ?? '';
    const [, mime, base64] = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(src) ?? [];
    if (mime !== asset.mime || createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex') !== asset.sha256)
      throw Error('配图与排版清单不一致，请刷新后再导出。');
    let ref = asset.ref.split(/[?#]/, 1)[0];
    try { ref = decodeURIComponent(ref); } catch { /* use literal filename */ }
    const name = path.posix.parse(ref.replaceAll('\\', '/')).name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 80) || '插图';
    const ext = Object.keys(imageTypes).find(key => imageTypes[key] === mime)!;
    return { filename: String(index + 1).padStart(2, '0') + '-' + name + ext, mime, base64 };
  });
}
