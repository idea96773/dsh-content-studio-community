import type { SnapshotResponse } from '@/shared/contract';
import {
  DEFAULT_PROVIDER_MODELS,
} from '@/shared/image-provider-ids';
import { ARTICLE_STATUS_LABEL, RUN_STATUS_LABEL } from '../lib/format';
import type { Route } from '../lib/router';

export const observations = { verified: '已验证', error: '调用异常' } as const;
function modelState(configured: boolean, evidence?: keyof typeof observations) {
  return configured ? (evidence ? observations[evidence] : '已配置') : '未配置';
}

export function studioModels({ config, modelActivity }: SnapshotResponse) {
  const { provider, model } = config.settings.llmDefault;
  const chain = config.imageProviders;
  const images = chain[0]?.providerId === 'youchuang' ? [chain[0]]
    : chain.filter((p) => config.credentials[p.credentialRef]?.configured);
  const rows = [
    {
      label: '文本模型',
      name: [provider, model].filter(Boolean).join(' / '),
      state: modelState(!!(provider && model), modelActivity?.text),
    },
    ...images.map((p) => ({
      label: '图像模型',
      name: [p.providerId === 'youchuang' ? '优创 AI · ZQPL' : p.providerId, p.model || DEFAULT_PROVIDER_MODELS[p.providerId]].join(' / '),
      state: modelState(!!config.credentials[p.credentialRef]?.configured, modelActivity?.images[p.providerId]),
    })),
  ];
  if (!images.length) rows.push({ label: '图像模型', name: '', state: '未配置' });
  return rows;
}

export interface TodayItem {
  key: string;
  time: number;
  title: string;
  state: string;
  route: Route;
}
export function studioDay(snapshot: SnapshotResponse) {
  const today = new Date(snapshot.serverNow);
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const articles = new Map(snapshot.articles.map((a) => [a.id, a]));
  const schedules = new Map(snapshot.schedules.map((s) => [s.id, s]));
  const items: TodayItem[] = [];
  for (const run of snapshot.runs) {
    const time = Date.parse(run.startedAt);
    if (!(time >= +today && time < +tomorrow)) continue;
    const article = run.articleId && articles.get(run.articleId);
    const schedule = run.scheduleId && schedules.get(run.scheduleId);
    items.push({
      key: run.id,
      time,
      title: article
        ? article.title
        : schedule
          ? schedule.name
          : run.trigger === 'schedule'
            ? '定时写作任务'
            : '手动写作任务',
      state: RUN_STATUS_LABEL[run.status],
      route: article
        ? { kind: 'article', id: article.id }
        : { kind: run.trigger === 'schedule' ? 'schedule' : 'home' },
    });
  }
  for (const s of snapshot.schedules) {
    const time = Date.parse(s.nextRunAt);
    if (s.enabled && time >= +today && time < +tomorrow)
      items.push({ key: s.id, time, title: s.name, state: '已排期', route: { kind: 'schedule' } });
  }
  const week = snapshot.articles.filter(
    (a) =>
      Date.parse(a.updatedAt) >= +monday && Date.parse(a.updatedAt) <= Date.parse(snapshot.serverNow),
  );
  const progress = (['editing', 'rendered', 'pushed', 'failed'] as const).map((status) => ({
    status,
    label: ARTICLE_STATUS_LABEL[status],
    count: week.filter((a) => a.status === status).length,
  }));
  return { items: items.sort((a, b) => a.time - b.time), progress, monday, sunday };
}
