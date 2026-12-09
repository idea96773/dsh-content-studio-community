import { zipSync } from 'fflate';
import { articleParts, type Publication } from './VisualArticle';

export const cardLayouts = { headline: '封面标题', statement: '观点', list: '清单', comparison: '比较', timeline: '时间线', evidence: '证据', story: '叙事', image: '插图' } as const;
export const profiles = {
  authority: { label: '医学权威', bg: '#f5f7f8', ink: '#12232e', muted: '#556770', accent: '#1f506d', soft: '#dce8ed' },
  explainer: { label: '科普讲解', bg: '#fbf8ed', ink: '#183d39', muted: '#506762', accent: '#216e63', soft: '#e3efe5' },
  narrative: { label: '患者叙事', bg: '#f6eee5', ink: '#493931', muted: '#735f55', accent: '#845340', soft: '#e9dbcb' },
} as const;
export type CardLayout = keyof typeof cardLayouts;
export type CardStyle = { profile: keyof typeof profiles; accent: string; brand: string; footer: string; logo?: string };
export type VisualCard = { layout: CardLayout; title: string; body: string; source: string; planIndex?: number; id?: string; image?: string; placement?: 'illustration' | 'full' };

function plain(value: string) {
  return value.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+)/gm, '').replace(/(\*\*|__|`)/g, '').replace(/\n{2,}/g, '\n').trim();
}
export function planCards(article: Publication, claims: { claim: string; source: string }[] = []): VisualCard[] {
  const pages: VisualCard[] = [];
  for (const part of articleParts(article)) {
    const body = plain(part.body);
    const sentences = body.match(/[^。！？\n]+[。！？]?/gu) ?? [];
    let buffer = '';
    const add = () => {
      const sources = [...new Set(claims.filter(row => row.claim && buffer.includes(row.claim)).map(row => row.source))];
      const layout = !pages.length ? 'headline' : /清单|步骤/.test(part.heading) ? 'list' : /比较|对比|区别/.test(part.heading) ? 'comparison' : /时间线|历程/.test(part.heading) ? 'timeline' : sources.length ? 'evidence' : 'story';
      pages.push({ layout, title: part.heading || article.title, body: buffer.trim(), source: sources.join('；') });
      buffer = '';
    };
    for (const sentence of sentences) {
      if (buffer && buffer.length + sentence.length > 180) add();
      buffer += (buffer ? '\n' : '') + sentence;
    }
    if (buffer || part.heading) add();
  }
  if (!pages.length) pages.push({ layout: 'headline', title: article.title, body: article.digest || '', source: '' });
  return pages.map((card, planIndex) => ({ ...card, planIndex, id: 'source-' + planIndex }));
}

const FONT = '"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
function font(ctx: CanvasRenderingContext2D, size: number, weight = 400) { ctx.font = weight + ' ' + size + 'px ' + FONT; }
function lines(ctx: CanvasRenderingContext2D, content: string, width: number) {
  const result: string[] = [];
  for (const paragraph of content.split(/\n/)) {
    let line = '';
    for (const ch of Array.from(paragraph)) {
      if (line && ctx.measureText(line + ch).width > width) { result.push(line); line = ''; }
      line += ch;
    }
    result.push(line);
  }
  return result;
}
function fit(ctx: CanvasRenderingContext2D, text: string, width: number, height: number, size: number, min: number, weight: number, leading: number) {
  for (let n = size; n >= min; n -= 1) {
    font(ctx, n, weight);
    const rows = lines(ctx, text, width);
    if (rows.length * n * leading <= height) return { rows, size: n, step: n * leading };
  }
  throw Error('文字超出卡片安全区域，请缩短文案、拆分段落或另加一张。');
}
function write(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, height: number, size: number, min: number, weight = 400, leading = 1.48) {
  const spec = fit(ctx, text, width, height, size, min, weight, leading);
  spec.rows.forEach((row, i) => ctx.fillText(row, x, y + i * spec.step));
  return spec.rows.length * spec.step;
}
function drawCover(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / image.width, h / image.height);
  const sw = w / scale, sh = h / scale;
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h);
}
export function decodeLocalImage(url: string): Promise<HTMLImageElement> {
  if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(url)) return Promise.reject(Error('仅支持本机 PNG、JPEG 或 WebP。'));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(Error('这张图片无法读取，请重新选择。'));
    img.src = url;
  });
}

export async function renderCard(card: VisualCard, style: CardStyle, index: number, count: number) {
  if (!card.title.trim()) throw Error('请填写当前卡片标题。');
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1440;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('浏览器无法创建画布。');
  const palette = profiles[style.profile], accent = style.accent || palette.accent;
  const [photo, logo] = await Promise.all([card.image && decodeLocalImage(card.image), style.logo && decodeLocalImage(style.logo)]);
  ctx.textBaseline = 'top';
  ctx.fillStyle = palette.bg; ctx.fillRect(0, 0, 1080, 1440);
  if (photo && card.placement === 'full') {
    drawCover(ctx, photo, 0, 0, 1080, 1440);
    ctx.fillStyle = 'rgba(255,255,255,.88)'; ctx.fillRect(52, 46, 976, 1348);
  }
  ctx.fillStyle = accent; ctx.fillRect(0, 0, 1080, 13);
  let labelX = 80;
  if (logo) {
    const scale = Math.min(95 / logo.width, 52 / logo.height);
    ctx.drawImage(logo, 80, 60, logo.width * scale, logo.height * scale);
    labelX += logo.width * scale + 18;
  }
  ctx.fillStyle = accent;
  write(ctx, style.brand, labelX, 74, 770 - (labelX - 80), 52, 26, 18, 700);
  ctx.fillStyle = palette.muted; font(ctx, 24, 600);
  ctx.textAlign = 'right'; ctx.fillText(String(index + 1).padStart(2,'0') + ' / ' + String(count).padStart(2,'0'), 1000, 76); ctx.textAlign = 'left';
  ctx.fillStyle = palette.soft; ctx.fillRect(80, 134, 920, 3);
  const hero = card.layout === 'headline' || card.layout === 'statement';
  const shortStatement = !photo && card.title.length <= 32 && card.body.length <= 58 &&
    ['headline','statement','story'].includes(card.layout);
  const titleTop = shortStatement ? 424 : 282;
  if (shortStatement && hero) {
    ctx.fillStyle = palette.soft; ctx.fillRect(0, titleTop - 120, 1080, 680);
  }
  ctx.fillStyle = accent; font(ctx, 28, 700);
  ctx.fillText(cardLayouts[card.layout], 80, titleTop - 76);
  let y = titleTop;
  ctx.fillStyle = palette.ink;
  y += write(ctx, card.title, 80, y, 920, 370, hero ? 94 : 76, 44, 700, 1.22) + 40;
  ctx.fillStyle = accent; ctx.fillRect(80, y, hero ? 140 : 78, 9); y += 54;
  const hasIllustration = photo && card.placement !== 'full';
  if (hasIllustration && photo) {
    const height = card.body.length > 100 ? 235 : 330;
    drawCover(ctx, photo, 80, y, 920, height); y += height + 35;
  }
  const bottom = card.source ? 1198 : 1262;
  const space = bottom - y;
  const rows = card.body.split(/\n+/).filter(Boolean);
  ctx.fillStyle = palette.ink;
  if (card.layout === 'comparison' && rows.length >= 2) {
    const middle = Math.ceil(rows.length / 2);
    ctx.fillStyle = palette.soft; ctx.fillRect(80, y, 444, space); ctx.fillRect(548, y, 452, space);
    ctx.fillStyle = palette.ink;
    write(ctx, rows.slice(0, middle).join('\n'), 106, y + 30, 391, space - 60, 42, 30);
    write(ctx, rows.slice(middle).join('\n'), 576, y + 30, 396, space - 60, 42, 30);
  } else if (['timeline','list'].includes(card.layout) && rows.length) {
    const rowH = Math.min(210, space / rows.length);
    if (card.layout === 'timeline') { ctx.fillStyle = accent; ctx.fillRect(94, y + 16, 3, rowH * (rows.length - 1)); }
    rows.forEach((row, n) => {
      const top = y + n * rowH;
      ctx.fillStyle = accent;
      if (card.layout === 'timeline') { ctx.beginPath(); ctx.arc(95, top + 16, 10, 0, 2*Math.PI); ctx.fill(); }
      else { font(ctx, 28, 700); ctx.fillText(String(n+1).padStart(2, '0'), 80, top + 4); }
      ctx.fillStyle = palette.ink; write(ctx, row, 148, top, 850, rowH - 15, 40, 30);
    });
  } else if (card.body) {
    if (card.layout === 'evidence') { ctx.fillStyle = palette.soft; ctx.fillRect(80, y, 920, space); }
    const inset = card.layout === 'evidence' ? 32 : 0;
    ctx.fillStyle = palette.ink; write(ctx, card.body, 80 + inset, y + inset, 920 - 2*inset, space - 2*inset, hero ? 48 : 42, 30);
  }
  if (card.source) { ctx.fillStyle = palette.muted; write(ctx, '出处　' + card.source, 80, 1210, 920, 99, 24, 20); }
  ctx.fillStyle = accent; ctx.fillRect(80, 1320, 920, 2);
  ctx.fillStyle = palette.muted; write(ctx, style.footer, 80, 1345, 920, 65, 25, 20);
  return canvas;
}
export function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('PNG 编码失败，请重试。')), 'image/png'));
}
export async function cardBundle(cards: VisualCard[], style: CardStyle) {
  const files: Record<string, Uint8Array> = {};
  for (let index = 0; index < cards.length; index++) {
    try {
      const blob = await canvasBlob(await renderCard(cards[index], style, index, cards.length));
      files['P' + String(index + 1).padStart(2, '0') + '.png'] = new Uint8Array(await blob.arrayBuffer());
    } catch (error) { throw Error('第 ' + (index + 1) + ' 张：' + (error instanceof Error ? error.message : String(error))); }
  }
  return zipFiles(files);
}

export function zipFiles(files: Record<string, Uint8Array>) {
  const bytes = zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });
  return new Blob([new Uint8Array(bytes)], { type: 'application/zip' });
}
