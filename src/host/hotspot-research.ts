import { randomUUID } from 'node:crypto';
import {
  hotspotKeywordsRecordSchema,
  hotspotResearchCommands,
  hotspotSourceCacheSchema,
  hotspotSourceConfigSchema,
  hotspotSourceStatusSchema,
  type HotspotErrorCategory,
  type HotspotResearchCommand,
  type HotspotResearchItem,
  type HotspotResearchOverview,
  type HotspotSourceCacheRecord,
  type HotspotSourceConfig,
  type HotspotSourceStatus,
  type HotspotSourceTestResult,
  type HotspotSourceView,
  type PeerResearchHotspotItem,
} from '../shared/hotspot-research';
import { OutboundPolicyError, outboundUrl, publicPeer } from './outbound-address';
import { publicFetch, readBoundedBytes } from './outbound-http';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import { redactLogText } from './redaction';
import { WewriteServiceError } from './service-errors';

const MAX_FEED_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const LEGACY_AGGREGATOR_ID = 'legacy-aggregator';
const STATIC_DNS_PLACEHOLDER = async () => [{ address: '93.184.216.34', family: 4 }];

/** Static AUD-09 pre-check: validates URL syntax, rejects local names and non-public literal IPs before save/fetch. */
async function assertStaticOutboundTarget(rawUrl: string): Promise<URL> {
  const url = outboundUrl(rawUrl);
  await publicPeer(url, STATIC_DNS_PLACEHOLDER);
  return url;
}

export const hotspotResearchSpec = {
  name: 'dsh_studio_hotspot_research',
  version: 1,
  tables: {
    sources: { valueSchema: hotspotSourceConfigSchema },
    status: { valueSchema: hotspotSourceStatusSchema },
    cache: { valueSchema: hotspotSourceCacheSchema },
    keywords: { valueSchema: hotspotKeywordsRecordSchema },
  },
} as const;

export const BUILTIN_HOTSPOT_SOURCES: readonly HotspotSourceConfig[] = [
  {
    id: 'hackernews',
    name: 'Hacker News 热门榜',
    kind: 'hackernews',
    url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30',
    enabled: false,
    builtIn: true,
    category: 'tech',
    description: 'Hacker News 官方 Algolia 首页接口，适合科技与 AI 趋势追踪。',
  },
  {
    id: 'who-news-rss',
    name: 'WHO 官方健康动态 (RSS)',
    kind: 'rss',
    url: 'https://www.who.int/rss-feeds/news-english.xml',
    enabled: false,
    builtIn: true,
    category: 'medical',
    description: '世界卫生组织官方新闻订阅源，适合公共卫生与权威医学动态追踪。',
  },
  {
    id: 'nih-news-rss',
    name: 'NIH 官方医学研究动态 (RSS)',
    kind: 'rss',
    url: 'https://www.nih.gov/news-events/news-releases/rss.xml',
    enabled: false,
    builtIn: true,
    category: 'medical',
    description: '美国国立卫生研究院官方研究发布 RSS（默认关闭，可按需开启）。',
  },
];

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function firstTagContent(block: string, tags: readonly string[]): string {
  for (const tag of tags) {
    const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
    if (match?.[1]) {
      const value = decodeXmlEntities(match[1]);
      if (value) return value;
    }
  }
  return '';
}

function atomHref(block: string): string {
  for (const [tag] of block.matchAll(/<link\b[^>]*>/gi)) {
    const href = /\shref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const rel = /\srel\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (href && (!rel || rel === 'alternate')) return decodeXmlEntities(href);
  }
  return firstTagContent(block, ['link', 'guid']);
}

export function parseRssOrAtomFeed(
  xmlText: string,
  source: Pick<HotspotSourceConfig, 'id' | 'name' | 'kind'>,
  fetchedAt: string,
  limit = 30,
): HotspotResearchItem[] {
  const trimmed = xmlText.trim();
  if (!trimmed.startsWith('<') || (!/<rss\b/i.test(trimmed) && !/<feed\b/i.test(trimmed) && !/<rdf:RDF\b/i.test(trimmed))) {
    throw new WewriteServiceError('hotspot-parse-error', '上游返回内容不是有效的 RSS 或 Atom XML 订阅格式');
  }
  const blocks: string[] = [];
  const itemPattern = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemPattern.exec(trimmed)) !== null && blocks.length < limit) {
    blocks.push(match[2]);
  }
  const items: HotspotResearchItem[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const title = firstTagContent(block, ['title']);
    if (!title) continue;
    const rawUrl = atomHref(block);
    const safeUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
    const publishedAt = firstTagContent(block, ['pubDate', 'published', 'updated', 'dc:date']) || null;
    const summary = firstTagContent(block, ['description', 'summary', 'content:encoded', 'content'])
      .replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 280);
    items.push({
      id: `${source.id}:${i + 1}:${title.slice(0, 40)}`,
      sourceId: source.id,
      sourceName: source.name,
      sourceKind: source.kind,
      title: title.slice(0, 300),
      url: safeUrl,
      rank: items.length + 1,
      publishedAt,
      summary,
      fetchedAt,
      stale: false,
    });
  }
  return items;
}

export function parseHackerNewsPayload(
  payload: unknown,
  source: Pick<HotspotSourceConfig, 'id' | 'name' | 'kind'>,
  fetchedAt: string,
  limit = 30,
): HotspotResearchItem[] {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { hits?: unknown }).hits)) {
    throw new WewriteServiceError('hotspot-parse-error', 'Hacker News 接口返回的 JSON 缺少 hits 数组');
  }
  const hits = (payload as { hits: Array<{ title?: string; url?: string; objectID?: string; created_at?: string; points?: number; num_comments?: number }> }).hits;
  return hits
    .filter((hit) => typeof hit.title === 'string' && hit.title.trim().length > 0)
    .slice(0, limit)
    .map((hit, index) => {
      const url =
        typeof hit.url === 'string' && /^https?:\/\//i.test(hit.url)
          ? hit.url
          : `https://news.ycombinator.com/item?id=${hit.objectID ?? ''}`;
      const meta: string[] = [];
      if (typeof hit.points === 'number') meta.push(`${hit.points} 票`);
      if (typeof hit.num_comments === 'number') meta.push(`${hit.num_comments} 条讨论`);
      return {
        id: `${source.id}:${hit.objectID ?? index + 1}`,
        sourceId: source.id,
        sourceName: source.name,
        sourceKind: source.kind,
        title: hit.title!.trim().slice(0, 300),
        url,
        rank: index + 1,
        publishedAt: typeof hit.created_at === 'string' ? hit.created_at : null,
        summary: meta.join(' · '),
        fetchedAt,
        stale: false,
      };
    });
}

export function parseDailyHotPayload(
  payload: unknown,
  source: Pick<HotspotSourceConfig, 'id' | 'name' | 'kind'>,
  fetchedAt: string,
  limit = 30,
): HotspotResearchItem[] {
  const envelope = payload && typeof payload === 'object' ? payload as Record<string,unknown> : {};
  const isJsonFeed = envelope.version === 'https://jsonfeed.org/version/1' || envelope.version === 'https://jsonfeed.org/version/1.1';
  const entries = Array.isArray(payload) ? payload : isJsonFeed ? envelope.items : envelope.data;
  if (!Array.isArray(entries)) {
    throw new WewriteServiceError('hotspot-parse-error', '聚合源返回的 JSON 缺少有效的 JSON Feed items 或 DailyHotApi 条目数组');
  }
  const items: HotspotResearchItem[] = [];
  for (let i = 0; i < entries.length && items.length < limit; i += 1) {
    const raw = entries[i] as {
      title?: unknown;
      url?: unknown;
      mobileUrl?: unknown;
      desc?: unknown;
      name?: unknown;
      hot?: unknown;
      timestamp?: unknown;
      content_text?: unknown;
      summary?: unknown;
      date_published?: unknown;
    } | null;
    if (!raw || typeof raw !== 'object') continue;
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const rawUrl = typeof raw.url === 'string' ? raw.url.trim() : typeof raw.mobileUrl === 'string' ? raw.mobileUrl.trim() : '';
    if (!title) continue;
    const safeUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
    const description = isJsonFeed ? raw.summary || raw.content_text : raw.desc || raw.summary;
    const desc = typeof description === 'string' ? description.trim().slice(0, 260) : '';
    const hotLabel = typeof raw.hot === 'number' || typeof raw.hot === 'string' ? `源站热度指标：${raw.hot}` : '';
    items.push({
      id: `${source.id}:${i + 1}:${title.slice(0, 40)}`,
      sourceId: source.id,
      sourceName: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : source.name,
      sourceKind: source.kind,
      title: title.slice(0, 300),
      url: safeUrl,
      rank: items.length + 1,
      publishedAt: isJsonFeed && typeof raw.date_published === 'string' ? raw.date_published : typeof raw.timestamp === 'string' ? raw.timestamp : null,
      summary: [desc, hotLabel].filter(Boolean).join(' · ').slice(0, 280),
      fetchedAt,
      stale: false,
    });
  }
  return items;
}

export function classifyHotspotError(error: unknown): { category: HotspotErrorCategory; message: string } {
  if (error instanceof OutboundPolicyError) {
    return {
      category: 'policy-blocked',
      message: `${error.message}（受 AUD-09 出站安全策略保护：仅允许公网 HTTP/HTTPS 地址，禁止内网、回环及不安全重定向）`,
    };
  }
  if (error instanceof WewriteServiceError) {
    if (error.code === 'hotspot-unconfigured') return { category: 'unconfigured', message: error.message };
    if (error.code === 'hotspot-parse-error') return { category: 'parse-error', message: error.message };
    if (error.code === 'hotspot-http-error') return { category: 'http-error', message: error.message };
  }
  const errObj = error as { name?: string; code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = String(errObj?.code ?? errObj?.cause?.code ?? '').toUpperCase();
  const rawMessage = redactLogText(errObj instanceof Error ? errObj.message : String(error ?? '未知错误'));
  const combined = `${code} ${rawMessage}`.toUpperCase();

  if (errObj?.name === 'TimeoutError' || errObj?.name === 'AbortError' || combined.includes('TIMEOUT') || combined.includes('ETIMEDOUT') || combined.includes('ABORT')) {
    return {
      category: 'timeout',
      message: '请求超时（10 秒内未响应）。若处于需要代理或受限网络环境，公网直连可能无法访问境外数据源，建议添加国内可直连的 RSS 或 DailyHotApi 聚合源。',
    };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || combined.includes('ENOTFOUND') || combined.includes('GETADDRINFO')) {
    return {
      category: 'dns',
      message: `域名解析失败（${code || 'DNS'}）。请检查数据源域名是否正确及本机 DNS 网络连通性。`,
    };
  }
  if (code.includes('CERT') || code.includes('TLS') || code.includes('SSL') || combined.includes('CERTIFICATE') || combined.includes('UNABLE_TO_VERIFY')) {
    return {
      category: 'tls',
      message: `TLS 证书校验失败（${code || 'TLS'}）。系统保持严格证书校验以保障安全，请核对目标站点 HTTPS 证书或更换可信数据源。`,
    };
  }
  if (error instanceof SyntaxError || combined.includes('JSON')) {
    return {
      category: 'parse-error',
      message: '上游返回内容无法解析为合法 JSON，请确认该数据源的类型（RSS / DailyHotApi）是否匹配。',
    };
  }
  return {
    category: 'network',
    message: `网络连接失败：${rawMessage}。若本机网络依赖代理访问境外站点，建议配置可直连的中文 RSS 或自建公网 DailyHotApi 聚合源。`,
  };
}

function defaultStatus(sourceId: string): HotspotSourceStatus {
  return {
    sourceId,
    status: 'idle',
    lastAttemptAt: null,
    lastSuccessAt: null,
    errorCategory: null,
    lastError: null,
    itemCount: 0,
    latencyMs: null,
  };
}

export interface HotspotResearchDeps {
  readonly domains: StorageDomainService;
  readonly fetchImpl?: typeof fetch;
  readonly getLegacyAggregatorUrl: () => string;
  readonly listPeerItems?: (accountId: string) => Promise<PeerResearchHotspotItem[]>;
  readonly now?: () => Date;
  readonly assertWritableScope: (accountId: string | null) => void;
  readonly currentAccount: () => string | null;
}

export class HotspotResearchService {
  private handle?: Promise<StorageDomainHandle>;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: HotspotResearchDeps) {}

  private nowIso() {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  private async open() {
    if (!this.handle) {
      this.handle = this.deps.domains.open(hotspotResearchSpec);
      void this.handle.catch(() => {
        this.handle = undefined;
      });
    }
    return this.handle;
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action, action);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async effectiveSources(): Promise<HotspotSourceConfig[]> {
    const handle = await this.open();
    const table = handle.table('sources');
    const stored = new Map<string, HotspotSourceConfig>();
    for (const [, raw] of table.entries()) {
      const parsed = hotspotSourceConfigSchema.safeParse(raw);
      if (parsed.success) stored.set(parsed.data.id, parsed.data);
    }

    const result: HotspotSourceConfig[] = [];
    const seen = new Set<string>();
    for (const builtin of BUILTIN_HOTSPOT_SOURCES) {
      const override = stored.get(builtin.id);
      result.push(
        override
          ? { ...builtin, enabled: override.enabled, name: override.name, description: override.description }
          : { ...builtin },
      );
      seen.add(builtin.id);
    }

    const legacyUrl = this.deps.getLegacyAggregatorUrl().trim();
    if (legacyUrl) {
      const override = stored.get(LEGACY_AGGREGATOR_ID);
      result.push({
        id: LEGACY_AGGREGATOR_ID,
        name: override?.name ?? '设置中心自定义聚合源',
        kind: 'dailyhot',
        url: legacyUrl,
        enabled: override?.enabled ?? true,
        builtIn: true,
        category: override?.category ?? 'general',
        description: override?.description ?? '同步自「模型与设置 → 热点数据源」的 DailyHotApi 聚合地址。',
      });
      seen.add(LEGACY_AGGREGATOR_ID);
    }

    for (const [id, cfg] of stored.entries()) {
      if (seen.has(id) || id === LEGACY_AGGREGATOR_ID) continue;
      result.push(cfg);
    }
    return result;
  }

  private async fetchSingleSource(
    source: Pick<HotspotSourceConfig, 'id' | 'name' | 'kind' | 'url'>,
    limit: number,
    signal?: AbortSignal,
  ): Promise<{ items: HotspotResearchItem[]; latencyMs: number }> {
    const started = Date.now();
    const url = source.url.trim();
    if (!url) {
      throw new WewriteServiceError('hotspot-unconfigured', '该数据源尚未配置请求地址');
    }
    // Enforce AUD-09 outbound policy before any network call
    await assertStaticOutboundTarget(url);
    const fetchImpl = this.deps.fetchImpl ?? publicFetch;
    const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const accept =
      source.kind === 'rss'
        ? 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1'
        : 'application/json';
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: accept, 'User-Agent': 'DSH-Content-Studio/0.1.1' },
      signal: combinedSignal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new WewriteServiceError('hotspot-http-error', `上游返回 HTTP ${response.status}`);
    }
    const bytes = await readBoundedBytes(response, MAX_FEED_BYTES, { signal: combinedSignal });
    const text = new TextDecoder().decode(bytes);
    const fetchedAt = this.nowIso();

    let items: HotspotResearchItem[];
    if (source.kind === 'rss') {
      items = parseRssOrAtomFeed(text, source, fetchedAt, limit);
    } else if (source.kind === 'hackernews') {
      items = parseHackerNewsPayload(JSON.parse(text), source, fetchedAt, limit);
    } else {
      items = parseDailyHotPayload(JSON.parse(text), source, fetchedAt, limit);
    }
    return { items, latencyMs: Math.max(1, Date.now() - started) };
  }

  private async buildOverview(accountId: string | null): Promise<HotspotResearchOverview> {
    const handle = await this.open();
    const statusTable = handle.table('status');
    const cacheTable = handle.table('cache');
    const keywordsTable = handle.table('keywords');
    const sources = await this.effectiveSources();

    const sourceViews: HotspotSourceView[] = [];
    const mergedItems: HotspotResearchItem[] = [];
    let lastRefreshAt: string | null = null;
    let hasStaleItems = false;

    for (const src of sources) {
      const rawStatus = statusTable.get(src.id);
      const parsedStatus = rawStatus ? hotspotSourceStatusSchema.safeParse(rawStatus) : null;
      const runtime = parsedStatus?.success ? parsedStatus.data : defaultStatus(src.id);
      if (runtime.lastAttemptAt && (!lastRefreshAt || runtime.lastAttemptAt > lastRefreshAt)) {
        lastRefreshAt = runtime.lastAttemptAt;
      }

      const rawCache = cacheTable.get(src.id);
      const parsedCache = rawCache ? hotspotSourceCacheSchema.safeParse(rawCache) : null;
      const cached: HotspotSourceCacheRecord | null = parsedCache?.success ? parsedCache.data : null;

      sourceViews.push({
        ...src,
        runtime,
        cachedCount: cached?.items.length ?? 0,
        cachedAt: cached?.fetchedAt ?? null,
      });

      if (src.enabled && cached && cached.items.length > 0) {
        const isStale = runtime.status === 'error' || runtime.status === 'empty';
        if (isStale) hasStaleItems = true;
        for (const item of cached.items) {
          mergedItems.push({ ...item, stale: isStale });
        }
      }
    }

    mergedItems.sort((a, b) => Number(a.stale) - Number(b.stale) || a.rank - b.rank || a.title.localeCompare(b.title));

    const kwScope = accountId ?? 'workspace';
    const rawKeywords = keywordsTable.get(kwScope);
    const parsedKw = rawKeywords ? hotspotKeywordsRecordSchema.safeParse(rawKeywords) : null;
    const keywords = parsedKw?.success ? parsedKw.data.keywords : [];

    const peerItems = accountId && this.deps.listPeerItems ? await this.deps.listPeerItems(accountId) : [];

    const enabledSources = sourceViews.filter((s) => s.enabled);
    const healthyCount = enabledSources.filter((s) => s.runtime.status === 'ok').length;
    const failedCount = enabledSources.filter((s) => s.runtime.status === 'error' || s.runtime.status === 'empty').length;

    return {
      sources: sourceViews,
      items: mergedItems,
      peerItems,
      keywords,
      lastRefreshAt,
      hasStaleItems,
      summary: {
        enabledCount: enabledSources.length,
        healthyCount,
        failedCount,
        liveItemCount: mergedItems.length,
        peerItemCount: peerItems.length,
      },
    };
  }

  private resolveAccountScope(requested?: string | null): string | null {
    const scope = requested === undefined ? this.deps.currentAccount() : requested;
    this.deps.assertWritableScope(scope);
    return scope;
  }

  async overview(accountId?: string | null): Promise<HotspotResearchOverview> {
    await this.tail;
    const scope = this.resolveAccountScope(accountId);
    return this.buildOverview(scope);
  }

  async refresh(
    input: { account_id?: string | null; sourceId?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<HotspotResearchOverview> {
    const scope = this.resolveAccountScope(input.account_id);
    const limit = input.limit ?? 30;
    const sources = await this.effectiveSources();
    const targets = input.sourceId
      ? sources.filter((s) => s.id === input.sourceId)
      : sources.filter((s) => s.enabled);

    if (input.sourceId && targets.length === 0) {
      throw new WewriteServiceError('hotspot-source-not-found', '未找到指定的热点数据源');
    }

    const perSourceLimit = Math.max(10, Math.min(40, limit));
    const settled = await Promise.all(
      targets.map(async (src) => {
        const attemptAt = this.nowIso();
        try {
          const { items, latencyMs } = await this.fetchSingleSource(src, perSourceLimit, signal);
          if (items.length === 0) {
            return {
              source: src,
              ok: false as const,
              empty: true as const,
              attemptAt,
              latencyMs,
              category: 'empty' as HotspotErrorCategory,
              message: '请求已连通，但上游未返回任何包含有效标题的热点条目。',
              items: [] as HotspotResearchItem[],
            };
          }
          return {
            source: src,
            ok: true as const,
            empty: false as const,
            attemptAt,
            latencyMs,
            category: null,
            message: null,
            items,
          };
        } catch (error) {
          const classified = classifyHotspotError(error);
          return {
            source: src,
            ok: false as const,
            empty: false as const,
            attemptAt,
            latencyMs: null,
            category: classified.category,
            message: classified.message,
            items: [] as HotspotResearchItem[],
          };
        }
      }),
    );

    return this.serialize(async () => {
      const handle = await this.open();
      const statusTable = handle.table('status');
      const cacheTable = handle.table('cache');

      for (const outcome of settled) {
        const prevRaw = statusTable.get(outcome.source.id);
        const prevParsed = prevRaw ? hotspotSourceStatusSchema.safeParse(prevRaw) : null;
        const prevSuccessAt = prevParsed?.success ? prevParsed.data.lastSuccessAt : null;

        if (outcome.ok) {
          await statusTable.put(outcome.source.id, {
            sourceId: outcome.source.id,
            status: 'ok',
            lastAttemptAt: outcome.attemptAt,
            lastSuccessAt: outcome.attemptAt,
            errorCategory: null,
            lastError: null,
            itemCount: outcome.items.length,
            latencyMs: outcome.latencyMs,
          });
          await cacheTable.put(outcome.source.id, {
            sourceId: outcome.source.id,
            fetchedAt: outcome.attemptAt,
            items: outcome.items,
          });
        } else {
          // Preserve existing cache on failure so the user does not lose previous successful items
          await statusTable.put(outcome.source.id, {
            sourceId: outcome.source.id,
            status: outcome.empty ? 'empty' : 'error',
            lastAttemptAt: outcome.attemptAt,
            lastSuccessAt: prevSuccessAt,
            errorCategory: outcome.category,
            lastError: outcome.message,
            itemCount: 0,
            latencyMs: outcome.latencyMs,
          });
        }
      }
      return this.buildOverview(scope);
    });
  }

  async testSource(
    input: {
      account_id?: string | null;
      sourceId?: string;
      draft?: { name: string; kind: HotspotSourceConfig['kind']; url: string };
    },
    signal?: AbortSignal,
  ): Promise<HotspotSourceTestResult> {
    this.resolveAccountScope(input.account_id);
    let target: Pick<HotspotSourceConfig, 'id' | 'name' | 'kind' | 'url'> | undefined;
    if (input.draft) {
      target = { id: 'draft-test', ...input.draft };
    } else if (input.sourceId) {
      const sources = await this.effectiveSources();
      target = sources.find((s) => s.id === input.sourceId);
    }
    if (!target) {
      throw new WewriteServiceError('hotspot-source-not-found', '请指定要测试的数据源或填写地址');
    }
    const started = Date.now();
    try {
      const { items, latencyMs } = await this.fetchSingleSource(target, 10, signal);
      if (items.length === 0) {
        return {
          ok: false,
          status: 'empty',
          category: 'empty',
          message: '连接成功，但未解析出有效热点条目，请检查源格式是否匹配。',
          itemCount: 0,
          latencyMs,
          sampleTitles: [],
        };
      }
      return {
        ok: true,
        status: 'ok',
        category: null,
        message: `连接与解析成功，获取到 ${items.length} 条样本热点。`,
        itemCount: items.length,
        latencyMs,
        sampleTitles: items.slice(0, 3).map((item) => item.title),
      };
    } catch (error) {
      const classified = classifyHotspotError(error);
      return {
        ok: false,
        status: 'error',
        category: classified.category,
        message: classified.message,
        itemCount: 0,
        latencyMs: Math.max(1, Date.now() - started),
        sampleTitles: [],
      };
    }
  }

  saveSource(input: {
    account_id?: string | null;
    source: {
      id?: string;
      name: string;
      kind: HotspotSourceConfig['kind'];
      url: string;
      enabled: boolean;
      category?: HotspotSourceConfig['category'];
      description?: string;
    };
  }): Promise<HotspotResearchOverview> {
    return this.serialize(async () => {
      const scope = this.resolveAccountScope(input.account_id);
      const existingBuiltIn = BUILTIN_HOTSPOT_SOURCES.find((s) => s.id === input.source.id);
      const isLegacy = input.source.id === LEGACY_AGGREGATOR_ID;
      const effectiveUrl = existingBuiltIn ? existingBuiltIn.url : isLegacy ? this.deps.getLegacyAggregatorUrl().trim() : input.source.url.trim();
      if (!effectiveUrl) {
        throw new WewriteServiceError('hotspot-unconfigured', '请填写有效的数据源 URL（仅支持公网 HTTP/HTTPS）');
      }
      try {
        await assertStaticOutboundTarget(effectiveUrl);
      } catch (error) {
        const classified = classifyHotspotError(error);
        throw new WewriteServiceError('hotspot-policy-blocked', classified.message);
      }
      const id = input.source.id ?? `src_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      const record: HotspotSourceConfig = hotspotSourceConfigSchema.parse({
        id,
        name: input.source.name.trim(),
        kind: existingBuiltIn ? existingBuiltIn.kind : isLegacy ? 'dailyhot' : input.source.kind,
        url: effectiveUrl,
        enabled: input.source.enabled,
        builtIn: Boolean(existingBuiltIn || isLegacy),
        category: input.source.category ?? existingBuiltIn?.category ?? 'general',
        description: input.source.description ?? existingBuiltIn?.description ?? '',
      });
      const handle = await this.open();
      await handle.table('sources').put(record.id, record);
      return this.buildOverview(scope);
    });
  }

  deleteSource(input: { account_id?: string | null; sourceId: string }): Promise<HotspotResearchOverview> {
    return this.serialize(async () => {
      const scope = this.resolveAccountScope(input.account_id);
      if (BUILTIN_HOTSPOT_SOURCES.some((s) => s.id === input.sourceId) || input.sourceId === LEGACY_AGGREGATOR_ID) {
        throw new WewriteServiceError('hotspot-builtin-protected', '内置数据源不可删除，请改为禁用开关');
      }
      const handle = await this.open();
      await handle.table('sources').delete(input.sourceId);
      await handle.table('status').delete(input.sourceId);
      await handle.table('cache').delete(input.sourceId);
      return this.buildOverview(scope);
    });
  }

  saveKeywords(input: { account_id?: string | null; keywords: string[] }): Promise<HotspotResearchOverview> {
    return this.serialize(async () => {
      const scope = this.resolveAccountScope(input.account_id);
      const kwScope = scope ?? 'workspace';
      const deduped = [...new Set(input.keywords.map((k) => k.trim()).filter(Boolean))].slice(0, 50);
      const handle = await this.open();
      await handle.table('keywords').put(kwScope, {
        scope: kwScope,
        keywords: deduped,
        updatedAt: this.nowIso(),
      });
      return this.buildOverview(scope);
    });
  }

  dispatch(method: HotspotResearchCommand, raw: unknown, signal?: AbortSignal) {
    switch (method) {
      case 'hotspot/research/overview': {
        const input = hotspotResearchCommands[method].parse(raw ?? {});
        return this.overview(input.account_id);
      }
      case 'hotspot/research/refresh': {
        const input = hotspotResearchCommands[method].parse(raw ?? {});
        return this.refresh(input, signal);
      }
      case 'hotspot/research/testSource': {
        const input = hotspotResearchCommands[method].parse(raw ?? {});
        return this.testSource(input, signal);
      }
      case 'hotspot/research/saveSource': {
        const input = hotspotResearchCommands[method].parse(raw ?? {});
        return this.saveSource(input);
      }
      case 'hotspot/research/deleteSource': {
        const input = hotspotResearchCommands[method].parse(raw ?? {});
        return this.deleteSource(input);
      }
      case 'hotspot/research/saveKeywords': {
        const input = hotspotResearchCommands[method].parse(raw ?? {});
        return this.saveKeywords(input);
      }
    }
  }

  async close() {
    await this.tail;
    if (this.handle) await (await this.handle).close();
  }
}
