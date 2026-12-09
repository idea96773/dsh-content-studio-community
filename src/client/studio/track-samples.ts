import type { SectorItem } from '@/shared/sector-results';
import type { Last30DaysItem } from '@/shared/last30days';

export interface Sample {
  title: string;
  url: string;
  platform: string;
  date: string | null;
  signal: string;
  sector?: SectorItem;
  local?: Last30DaysItem;
}

function canonical(value: string) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return ''; }
}

function grams(title: string) {
  const text = title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return new Set(text.length < 3 ? [text] : Array.from({length:text.length-2}, (_,i) => text.slice(i,i+3)));
}

export function groupSamples(rows: Sample[], terms: string[], now = Date.now()) {
  const seen = new Set<string>();
  const groups: {signature:Set<string>; items:Sample[]}[] = [];
  for (const item of rows) {
    const url = canonical(item.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const signature = grams(item.title);
    const group = groups.find(g => {
      const common = [...signature].filter(term => g.signature.has(term)).length;
      return common / (signature.size + g.signature.size - common) >= 0.55;
    });
    if (group) group.items.push(item);
    else groups.push({signature,items:[item]});
  }
  function rank(items: Sample[]) {
    const titles = items.map(i => i.title.toLocaleLowerCase());
    const matches = terms.filter(t => t && titles.some(title => title.includes(t.toLocaleLowerCase()))).length;
    const dates = items.map(i => Date.parse(i.date || '')).filter(d => d <= now);
    const fresh = dates.length ? 1 / (1+(now-Math.max(...dates))/86400000) : 0;
    const engaged = items.some(i => i.sector ? (i.sector.votes ?? 0)>0 || (i.sector.comments ?? 0)>0 : /[1-9]\d*/.test(i.local?.engagementText || ''));
    return 3*matches + new Set(items.map(i=>i.platform)).size + fresh + Number(engaged)*0.25;
  }
  return groups.map(g=>g.items).sort((a,b)=>rank(b)-rank(a));
}
