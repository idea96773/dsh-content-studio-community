import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { SectorQuery } from '../shared/sector-discovery';
import type { SectorItem } from '../shared/sector-results';
import type { SectorProfile } from '../shared/sector-profile';

const text = (v: unknown, max: number) =>
  typeof v === 'string'
    ? v
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';
const stamp = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v < 4102444800
    ? new Date(v * 1000).toISOString()
    : null;
const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const normalize = (v: string) => v.normalize('NFKC').toLowerCase();
export function sectorLink(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const u = new URL(raw);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !u.hostname.includes('.') ||
      isIP(u.hostname) ||
      !/^[a-z0-9.-]+$/.test(u.hostname) ||
      /\.(?:local|internal|localhost|arpa)$/.test(u.hostname) ||
      !/^\/[\w/%~.-]{1,450}$/.test(u.pathname) ||
      /\/(?:people|user|profile|patient|consult)(?:\/|$)/i.test(u.pathname) ||
      [...u.searchParams.keys()].some((k) => !['utm_source', 'utm_campaign', 'utm_medium'].includes(k))
    )
      return null;
    u.search = '';
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}
export function questionSamples(raw: Record<string, unknown>[], question: string) {
  const expected = new URL(question).pathname + '/answer/';
  return raw.flatMap((row) => {
    const url = sectorLink(row.Url),
      summary = text(row.Summary, 350);
    if (
      !url ||
      url.hostname !== 'www.zhihu.com' ||
      !url.pathname.startsWith(expected) ||
      !/^\d+\/?$/.test(url.pathname.slice(expected.length)) ||
      !summary ||
      hasPrivateText(summary)
    )
      return [];
    return [{ summary, url: url.href }];
  });
}
function hasPrivateText(s: string) {
  return /\S+@\S+|1[3-9]\d{9}|身份证|病历号|联系电话|患者[\u4e00-\u9fff]{1,3}某|我(?:的病历|被诊断|患有|母亲|父亲)/.test(
    s,
  );
}
export function sectorResults(
  raw: Record<string, unknown>[],
  q: SectorQuery,
  profile: SectorProfile,
  now: number,
) {
  const items: SectorItem[] = [],
    excluded: Record<string, number> = {},
    seen = new Set<string>();
  const omit = (reason: string) => {
    excluded[reason] = (excluded[reason] ?? 0) + 1;
  };
  const omittedSamples: { title: string; reason: string }[] = [];
  const words = [...new Set([q.query, ...profile.core, ...profile.longTail, ...profile.aliases])];
  for (const row of raw) {
    const title = text(row.Title, 500),
      summary = text(row.Summary ?? row.ContentText, 500);
    if (!title) {
      omit('缺少标题');
      continue;
    }
    const url = sectorLink(row.Url);
    if (!url) {
      omit('链接缺失或未通过安全格式检查');
      continue;
    }
    const zhihu = ['www.zhihu.com', 'zhihu.com', 'zhuanlan.zhihu.com'].includes(url.hostname);
    if (
      (q.source === 'zhihu_search' && !zhihu) ||
      (q.host !== 'all' &&
        url.hostname !== q.host &&
        !(q.host === 'toutiao.com' && url.hostname === 'www.toutiao.com'))
    ) {
      omit('来源域名不匹配');
      continue;
    }
    const corpus = normalize(title + ' ' + summary);
    if (hasPrivateText(corpus)) {
      omit('隐私线索');
      continue;
    }
    if (profile.exclude.some((w) => corpus.includes(normalize(w)))) {
      omit('命中排除词');
      continue;
    }
    const hits = words.filter((w) => corpus.includes(normalize(w)));
    if (!hits.length) {
      const reason = '标题与摘要未命中配置词';
      omit(reason);
      if (omittedSamples.length < 3) omittedSamples.push({ title, reason });
      continue;
    }
    const question = zhihu ? url.pathname.match(/^\/question\/(\d+)(?:\/|$)/)?.[1] : undefined;
    const answer = zhihu ? url.pathname.match(/\/answer\/(\d+)\/?$/)?.[1] : undefined;
    const canonical = answer ? 'zhihu/answer/' + answer : url.origin + url.pathname.replace(/\/$/, '');
    const id = createHash('sha256').update(canonical).digest('hex');
    if (seen.has(id)) {
      omit('重复链接');
      continue;
    }
    seen.add(id);
    const kind = text(row.ContentType, 24) || (answer ? 'answer' : question ? 'question' : '未知');
    items.push({
      id,
      url: url.href,
      host: url.hostname,
      title,
      summary: summary || null,
      kind,
      question: question ? 'https://www.zhihu.com/question/' + question : null,
      source: q.source,
      created: q.source === 'zhihu_search' ? stamp(row.CreateTime) : null,
      published: null,
      edited: stamp(row.EditTime),
      observed: new Date(now).toISOString(),
      period: q.days,
      votes: q.source === 'zhihu_search' ? count(row.VoteUpCount) : null,
      comments: q.source === 'zhihu_search' ? count(row.CommentCount) : null,
      hits,
      risk: profile.risk.filter((w) => corpus.includes(normalize(w))),
    });
  }
  return { items, excluded, omittedSamples, returned: raw.length };
}
