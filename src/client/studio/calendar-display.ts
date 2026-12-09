import type { CalendarFields, CalendarItem } from '@/shared/editorial-calendar';
import type { Strategy } from '@/shared/strategy';

export const productionStates = {
  planning: '待策划', writing: '待写作', drafted: '已完成草稿', cancelled: '已取消', archived: '已归档',
} satisfies Record<CalendarFields['status'], string>;
export const calendarLabels = {
  title: '选题', date: '预计日期', time: '预计时间', axisId: '所属主轴', columnId: '所属栏目',
  order: '排序', notes: '备注', delayed: '延期', status: '生产状态',
} satisfies Record<keyof CalendarFields, string>;

export function displayField(fields: CalendarFields, key: keyof CalendarFields, strategy?: Strategy) {
  if (key === 'status') return productionStates[fields.status];
  if (key === 'delayed') return fields.delayed ? '延期' : '正常';
  if (key === 'axisId') return strategy?.axes.find(a => a.id === fields.axisId)?.name || fields.axisId || '未分配';
  if (key === 'columnId') return strategy?.columns.find(c => c.id === fields.columnId)?.name || fields.columnId || '未分配';
  return String(fields[key]) || '—';
}

export function fieldsOf(item: CalendarItem): CalendarFields {
  const { title, date, time, axisId, columnId, order, notes, delayed, status } = item;
  return { title, date, time, axisId, columnId, order, notes, delayed, status };
}

export function chinaToday() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}
export function moveMonth(month: string, step: number) {
  const date = new Date(month + '-15T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + step);
  return date.toISOString().slice(0, 7);
}
export function inMonth(month: string, items: CalendarItem[], column: string, status: string) {
  return items.filter(item => item.date.startsWith(month + '-') &&
    (!column || item.columnId === column) && (!status || item.status === status))
    .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order ||
      a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
}
