import type { LaunchPlan } from './launch-plan';

const dayMs = 86_400_000;
const pilotCounts = [3, 3, 2, 2];

function usesHistoricalPilot(plan: LaunchPlan) {
  // The single-account template also supports unrelated subjects. Only its medical
  // variant carries this original phase or the original research/service columns.
  const medical = plan.stages.includes('规范管理与研究入门') ||
    plan.articles.some(row => row.columnId === 'science' && row.axisId === 'research') &&
    plan.articles.some(row => row.columnId === 'checks' && row.axisId === 'service');
  return plan.source.template === 'single' && medical && plan.cycleDays === 30 &&
    plan.articles.length === 10 && [2, 3].includes(plan.weeklyFrequency);
}

function calendarWeeks(plan: LaunchPlan) {
  return Array.from({ length: Math.ceil(plan.cycleDays / 7) }, (_, i) => {
    const days = Math.min(7, plan.cycleDays - i * 7);
    return { days, capacity: Math.ceil(plan.weeklyFrequency * days / 7) };
  });
}

export function calendarFrequencyNote(plan: LaunchPlan): string | null {
  if (usesHistoricalPilot(plan)) {
    return '原单账号首月建议四周各排 3、3、2、2 篇，按周一至周五交替测试 12:15 与 20:30。遇法定假日或调休，可在导入后调整。';
  }
  const capacity = calendarWeeks(plan).reduce((sum, week) => sum + week.capacity, 0);
  return plan.articles.length > capacity
    ? `按每周 ${plan.weeklyFrequency} 篇，${plan.cycleDays} 天可安排约 ${capacity} 篇。为在周期内排入 ${plan.articles.length} 篇，部分日期的建议频率会提高。`
    : null;
}

function weeklyCounts(plan: LaunchPlan, weeks: ReturnType<typeof calendarWeeks>) {
  let remaining = plan.articles.length;
  const counts = weeks.map(({ capacity }) => {
    const count = Math.min(remaining, capacity);
    remaining -= count;
    return count;
  });
  if (!remaining) return counts;
  // Spread overflow across the cycle in proportion to each week's available days.
  const remainders = weeks.map(({ days }, index) => {
    const share = remaining * days / plan.cycleDays;
    counts[index] += Math.floor(share);
    return { index, fraction: share % 1 };
  }).sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  const leftovers = plan.articles.length - counts.reduce((sum, value) => sum + value, 0);
  for (const { index } of remainders.slice(0, leftovers)) counts[index]++;
  return counts;
}

function daytimeSlot(slot: number, total: number) {
  // Generic estimates use the daytime editing window, with room for more than one
  // item on a busy date. These wall times are interpreted in Asia/Shanghai.
  const minute = 9 * 60 + Math.floor(slot * 9 * 60 / total);
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

export function suggestLaunchDates(plan: LaunchPlan): { date: string; time: string }[] {
  const start = Date.parse(plan.startDate + 'T00:00:00Z');
  const pilot = usesHistoricalPilot(plan);
  const weeks = calendarWeeks(plan);
  const counts = pilot ? pilotCounts : weeklyCounts(plan, weeks);
  const result: { date: string; time: string }[] = [];
  counts.forEach((count, week) => {
    if (!count) return;
    // Generate date labels using UTC arithmetic on calendar days. Never convert
    // these labels, or the separately stored Beijing wall time, into local hours.
    const dates = Array.from({ length: weeks[week].days }, (_, i) =>
      new Date(start + (week * 7 + i) * dayMs),
    ).filter(day => !pilot || (day.getUTCDay() !== 0 && day.getUTCDay() !== 6));
    const offsets = Array.from({ length: count }, (_, i) => pilot
      ? Math.round(i * (dates.length - 1) / (count - 1)) : Math.floor(i * dates.length / count));
    for (let i = 0; i < offsets.length;) {
      const offset = offsets[i];
      const date = dates[offset].toISOString().split('T')[0];
      if (date.length !== 10) throw new Error('建议排期超出支持的日期范围，请调整计划开始日期。');
      const first = i;
      while (i < offsets.length && offsets[i] === offset) i++;
      for (let slot = 0; slot < i - first; slot++) {
        const time = pilot ? (result.length % 2 ? '20:30' : '12:15') : daytimeSlot(slot, i - first);
        result.push({ date, time });
      }
    }
  });
  return result;
}
