import { createHash } from 'node:crypto';
import { imagePackage } from '../article-images';
import type { PendingLayoutOutput } from '../../shared/delivery';

export function draftBody(proof: PendingLayoutOutput) {
  if (proof.missingImages) throw Error('正文还有缺图，请补全或移除对应占位后应用排版');
  const images = imagePackage(proof.html, proof.imageAssets);
  const unique = new Map<string, {buffer:Buffer; mime:string; ref:string}>();
  const ids = new Map<string,string>();
  for (const [index,image] of images.entries()) {
    const asset = proof.imageAssets[index];
    const buffer = Buffer.from(image.base64,'base64');
    const sha = asset.sha256!;
    if (asset.bytes !== buffer.length || (ids.has(asset.ref) && ids.get(asset.ref) !== sha))
      throw Error('同一图片引用的内容已变化，请重新核对排版');
    ids.set(asset.ref,sha);
    unique.set(sha,{buffer,mime:image.mime,ref:asset.ref});
  }
  const replace = (urls: ReadonlyMap<string,string>) => proof.html.replace(/<img\b(?:[^<>"']|"[^"]*"|'[^']*')*>/giu, tag =>
    tag.replace(/(\ssrc=")data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)"/u, (_match,prefix:string,base64:string) => {
      const hash = createHash('sha256').update(Buffer.from(base64,'base64')).digest('hex');
      const url = urls.get(hash);
      if (url===undefined) throw Error('微信正文图与当前排版指纹不一致');
      return prefix + url.replaceAll('&','&amp;') + '"';
    }));
  return {unique, replace};
}

export function wechatImageUrl(raw:string) {
  const url = new URL(raw);
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port ||
      !/^(?:[a-z0-9-]+\.)*(?:qpic\.cn|qlogo\.cn)$/iu.test(url.hostname) || /[<>"\s]/u.test(raw))
    throw Error('微信未返回可用的正文图片地址');
  return raw;
}
export function coverCrops(width:number,height:number,x:number,y:number) {
  return ([['2.35_1',2.35],['1_1',1]] as const).map(([ratio,value])=>{
    const w=Math.min(1,value*height/width), h=Math.min(1,width/(value*height));
    const left=(1-w)*x/100, top=(1-h)*y/100;
    const coordinate=(v:number)=>String(Number(v.toFixed(8)));
    return {ratio,x1:coordinate(left),y1:coordinate(top),x2:coordinate(left+w),y2:coordinate(top+h)};
  });
}
