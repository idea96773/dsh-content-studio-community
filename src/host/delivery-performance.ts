import {
  metricNames, type DeliveryRecord, type MetricName, type ObservationRow, type PerformanceComparison,
  type PerformanceGroup, type PerformanceResult, type Platform,
} from '../shared/delivery';

const dayMs = 86_400_000;
const metricKeys = Object.keys(metricNames) as MetricName[];
type Snapshot = DeliveryRecord['feedback'][number];
type Group = Pick<PerformanceGroup, 'platform' | 'channel' | 'window' | 'key' | 'basis'> & {
  releases: Map<string, { recorded: number; row: ObservationRow }>;
};

function normalizeWindow(value: string) {
  const label = value.normalize('NFKC').replace(/\s+/gu,' ').trim();
  const match = /^(?:发布后\s*)?(\d+)\s*(小时|时|h|hours?|天|日|d|days?)$/iu.exec(label);
  if (!match) return label;
  const hours = Number(match[1]) * (/^(天|日|d)/iu.test(match[2]) ? 24 : 1);
  if (!Number.isSafeInteger(hours) || hours <= 0) return label;
  return hours % 24 === 0 && hours > 24 ? hours / 24 + ' 天' : hours + ' 小时';
}

function releaseKey(snapshot: Snapshot) {
  const { platform, channel, publishedAt } = snapshot.fields;
  return JSON.stringify([snapshot.sourceVersion, platform, channel, Date.parse(publishedAt)]);
}

// Select one whole snapshot for each release, observation window and measurement definition.
export function performanceGroups(records: DeliveryRecord[], start: number, end: number, limit = Infinity): PerformanceGroup[] {
  const groups = new Map<string, Group>();
  for (const record of records) {
    const editions = new Map(record.editions.map(e => [e.id, e]));
    const linked = new Map<string, Set<string>>();
    for (const snapshot of record.feedback) {
      const id = snapshot.fields.editionId;
      const edition = id && editions.get(id);
      if (!edition || edition.platform !== snapshot.fields.platform || edition.sourceVersion !== snapshot.sourceVersion) continue;
      const key = releaseKey(snapshot);
      const ids = linked.get(key) ?? new Set<string>();
      ids.add(edition.id);
      linked.set(key, ids);
    }
    for (const snapshot of record.feedback) {
      const f = snapshot.fields;
      const observed = Date.parse(f.observedAt);
      if (observed <= start || observed > end) continue;
      const release = releaseKey(snapshot);
      const matches = linked.get(release);
      if (!f.editionId && matches && matches.size > 1) continue;
      const editionId = f.editionId ?? matches?.values().next().value ?? null;
      const edition = editionId ? editions.get(editionId) : undefined;
      if (editionId && (edition?.platform !== f.platform || edition.sourceVersion !== snapshot.sourceVersion)) continue;
      const window = normalizeWindow(f.window);
      const basis = f.metricBasis ?? f.source;
      const key = JSON.stringify([f.platform, f.channel, window, f.metricBasis ? 'defined' : 'source', basis]);
      const group: Group = groups.get(key) ?? { platform: f.platform, channel: f.channel, window, basis, key, releases: new Map() };
      const identity = JSON.stringify([record.articleId, release, editionId]);
      const prior = group.releases.get(identity);
      const recorded = Date.parse(snapshot.recordedAt);
      if (prior && (Date.parse(prior.row.observedAt) > observed ||
          (Date.parse(prior.row.observedAt) === observed && prior.recorded > recorded))) continue;
      group.releases.set(identity, {recorded, row: {
        id: snapshot.id, articleId: record.articleId, sourceVersion: snapshot.sourceVersion, editionId,
        draftRevision: edition?.draftRevision, title: snapshot.title, source: f.source, channel: f.channel,
        observedAt: f.observedAt, publishedAt: f.publishedAt, metrics: f.metrics, reads: f.metrics.reads, saves: f.metrics.saves,
      }});
      groups.set(key, group);
    }
  }
  return [...groups.values()].map(({ releases, ...group }) => {
    const rows = [...releases.values()].map(item => item.row).sort((a,b) =>
      (b.reads ?? -1) - (a.reads ?? -1) || (b.saves ?? -1) - (a.saves ?? -1) ||
      Date.parse(b.observedAt) - Date.parse(a.observedAt) || a.id.localeCompare(b.id));
    const totals = {} as PerformanceGroup['totals'];
    for (const metric of metricKeys) {
      let sum = 0n, reported = 0;
      for (const row of rows) {
        const count = row.metrics[metric];
        if (count === undefined) continue;
        sum += BigInt(count);
        reported++;
      }
      totals[metric] = {sum: sum.toString(), reported};
    }
    return {...group, rows: rows.slice(0, limit), total: rows.length, windows: [group.window],
      articleCount: new Set(rows.map(row => row.articleId)).size, reads: totals.reads, saves: totals.saves, totals};
  }).sort((a,b) => b.total - a.total || a.key.localeCompare(b.key,'zh-CN',{numeric:true}));
}

export function accountPerformance(records: DeliveryRecord[], platform: Platform | 'all', days: number, requested?: string, now = Date.now()) {
  const groups = performanceGroups(records, days ? now - days * dayMs : -Infinity, now, 100);
  const window = requested ? normalizeWindow(requested) : undefined;
  if (platform === 'all') return {groups: groups.filter(group => !window || group.window === window)};
  const matching = groups.filter(group => group.platform === platform);
  const selected = matching.find(group => !window || group.window === window);
  // Preserve the original single-platform response. Return one compatible group, even for legacy clients.
  return { ...selected, windows: [...new Set(matching.map(group => group.window))], window: window ?? selected?.window ?? '',
    rows: selected?.rows ?? [], total: selected?.total ?? 0, reads: selected?.reads ?? {sum:'0',reported:0},
    saves: selected?.saves ?? {sum:'0',reported:0} } satisfies PerformanceResult;
}

export function articleComparison(record: DeliveryRecord, article: PerformanceComparison['article'], days: number, now = Date.now()): PerformanceComparison {
  const start = days ? now - days * dayMs : -Infinity;
  const current = performanceGroups([record], start, now);
  const previous = new Map((days ? performanceGroups([record], start - days * dayMs, start) : []).map(group => [group.key, group]));
  return {article, groups: current.map(group => {
    const prior = previous.get(group.key);
    const change: Partial<Record<MetricName, number>> = {};
    if (prior) for (const metric of metricKeys) {
      const a = group.totals[metric], b = prior.totals[metric];
      if (a.reported !== group.total || b.reported !== prior.total || b.sum === '0') continue;
      change[metric] = Number((BigInt(a.sum) - BigInt(b.sum)) * 10000n / BigInt(b.sum)) / 100;
    }
    return {...group, change};
  })};
}
