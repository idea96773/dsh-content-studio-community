import {availableLayoutThemes,DEFAULT_LAYOUT_THEME} from '../shared/layout-theme';
import {renderMarkdownBody} from './blocks';
import {resolveTheme} from './themes';
import {stripInternalMarkers} from './markdown';
import {escapeText,sanitizeUrl} from './sanitize';
import type {ConvertInput} from './convert';

export const visualThemes = availableLayoutThemes;
export const allVisualThemes = availableLayoutThemes;
export type Publication = {title:string;markdown:string;digest?:string};
export type LayoutOptions = {theme:string;fontSize:number;lineHeight:number};
export const defaultLayout:LayoutOptions = {theme:DEFAULT_LAYOUT_THEME,fontSize:16,lineHeight:1.85};
export function articleParts(article:Publication) {
  return stripInternalMarkers(article.markdown).split(/(?=^#{1,2} )/m).map(part=>{
    const heading=/^#{1,2} (.*)/.exec(part)?.[1] ?? '';
    return {heading,body:part.replace(/^#{1,2} .*\n?/,'')};
  });
}

export function makeVisualArticle(input:ConvertInput, edition:typeof visualThemes[number]) {
  const size=Number.isFinite(input.fontSize) ? Math.max(12,Math.min(32,input.fontSize!)) : 16;
  const spacing=Number.isFinite(input.lineHeight) ? Math.max(1,Math.min(3,input.lineHeight!)) : 1.85;
  const manual = edition.id==='studio-manual';
  const theme = {...resolveTheme(undefined),cleanRawMarkup:true,sourceImage:input.sourceImage ?? sanitizeUrl};
  theme.p='margin:0 0 1.1em;font-size:'+size+'px;line-height:'+spacing+';color:#282e33;';
  theme.h2=manual ? 'margin:28px 0 12px;border-left:4px solid #275581;padding:8px 12px;background:#eff5fa;font-size:19px;' :
    'margin:34px 0 18px;font-size:21px;letter-spacing:1px;color:#18594d;';
  theme.h3='margin:22px 0 10px;font-size:17px;font-weight:bold;';
  const summary=input.digest?.trim();
  const lead=manual && summary ? '<blockquote style="margin:0 0 20px;padding:12px;border:1px solid #ccd9e4">'+escapeText(summary)+'</blockquote>' : '';
  const body=renderMarkdownBody(stripInternalMarkers(input.markdown),theme);
  return '<section style="padding:0 10px;overflow-wrap:anywhere;line-height:'+spacing+';font-size:'+size+'px">'+lead+body+'</section>';
}
export function articleMarkup(article:Publication,options:LayoutOptions,brand:string) {
  const selected=visualThemes.find(t=>t.id===options.theme);
  if(!selected && options.theme!=='default')return '<p>当前版本不含原排版主题。请在原版交付，或选择新主题并应用排版。</p>';
  return makeVisualArticle({...article,...options,brand},selected ?? visualThemes[0]);
}
