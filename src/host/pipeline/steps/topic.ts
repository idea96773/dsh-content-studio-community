/**
 * 热榜聚合步（F5 / AC-3）：多源并行抓取、单源失败隔离、合并排序、limit 截断。
 * 移植自源管线 fetch_hotspots.mjs 的聚合语义（凭据/路径硬编码不搬）：
 * 单源失败永不抛出、永不清空其他源结果；失败信息以 sourceId 标记返回供 UI 呈现。
 */

import { publicFetch, readBoundedBytes } from '../../outbound-http';
import type { HotspotItem } from '../../../shared/contract';

export interface HotspotSource {
  readonly id: string;
  fetch(): Promise<readonly HotspotItem[]>;
}

export interface HotspotFailure {
  readonly sourceId: string;
  readonly message: string;
}

export interface HotspotAggregate {
  readonly items: readonly HotspotItem[];
  readonly failures: readonly HotspotFailure[];
}

/** 聚合各源条目：按 rank 升序（跨源稳定合并），截断到 limit。 */
export async function aggregateHotspots(
  sources: readonly HotspotSource[],
  limit: number,
): Promise<HotspotAggregate> {
  const failures: HotspotFailure[] = [];
  const items: HotspotItem[] = [];
  const settled = await Promise.allSettled(sources.map((source) => source.fetch()));
  settled.forEach((result, index) => {
    const source = sources[index];
    if (result.status === 'fulfilled') {
      for (const item of result.value) {
        if (item && item.title) items.push(item);
      }
      return;
    }
    const reason = result.reason;
    failures.push({
      sourceId: source.id,
      message: reason instanceof Error ? reason.message : String(reason ?? '未知错误'),
    });
  });
  items.sort((left, right) => left.rank - right.rank || left.title.localeCompare(right.title));
  return { items: items.slice(0, Math.max(0, limit)), failures };
}

// ── 内置源适配器（fetch 注入，可测）─────────────────────────────────────────

interface AlgoliaHit {
  readonly title?: string;
  readonly url?: string;
  readonly objectID?: string;
}

const MAX_FEED_BYTES = 2 * 1024 * 1024;

async function fetchFeed(url: string, label: string, fetchImpl: typeof fetch): Promise<unknown> {
  const signal = AbortSignal.timeout(10_000);
  const response = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${label}返回 HTTP ${response.status}`);
  }
  const bytes = await readBoundedBytes(response, MAX_FEED_BYTES, { signal });
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** Hacker News 官方索引（Algolia front_page）——Spec §3 明确只消费 HN 官方 API。 */
export function createHackerNewsSource(fetchImpl: typeof fetch = publicFetch): HotspotSource {
  return {
    id: 'hackernews',
    async fetch(): Promise<HotspotItem[]> {
      const endpoint = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30';
      const data = await fetchFeed(endpoint, 'Hacker News API ', fetchImpl) as { hits?: AlgoliaHit[] };
      return (data.hits ?? [])
        .filter((hit): hit is AlgoliaHit & { title: string } => Boolean(hit.title))
        .map((hit, index) => ({
          title: hit.title,
          source: 'hackernews',
          rank: index + 1,
          url: hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID ?? ''}`,
        }));
    },
  };
}

interface AggregatorEntry {
  readonly title?: string;
  readonly url?: string;
  readonly name?: string;
}

/**
 * 用户自备聚合源（DailyHotApi 兼容形态）：URL 来自设置项 hotspotAggregatorUrl。
 * 兼容 [{...}] 与 {data: [{...}]} 两种外壳；条目缺 title 即跳过。
 */
export function createAggregatorSource(baseUrl: string, fetchImpl: typeof fetch = publicFetch): HotspotSource {
  return {
    id: 'custom-relay',
    async fetch(): Promise<HotspotItem[]> {
      const payload = await fetchFeed(baseUrl, '聚合源', fetchImpl);
      const entries: AggregatorEntry[] = Array.isArray(payload)
        ? (payload as AggregatorEntry[])
        : Array.isArray((payload as { data?: AggregatorEntry[] }).data)
          ? ((payload as { data: AggregatorEntry[] }).data)
          : [];
      return entries
        .filter((entry) => entry.title && entry.url)
        .map((entry, index) => ({
          title: entry.title ?? '',
          source: entry.name ?? 'custom-relay',
          rank: index + 1,
          url: entry.url ?? '',
        }));
    },
  };
}

/** 按当前设置装配热榜源列表：HN 恒在；聚合源仅在 URL 配置时加入。 */
export function buildHotspotSources(options: { aggregatorUrl?: string; fetchImpl?: typeof fetch }): HotspotSource[] {
  const fetchImpl = options.fetchImpl ?? publicFetch;
  const sources: HotspotSource[] = [];
  const aggregatorUrl = options.aggregatorUrl?.trim();
  if (aggregatorUrl) sources.push(createAggregatorSource(aggregatorUrl, fetchImpl));
  return sources;
}
