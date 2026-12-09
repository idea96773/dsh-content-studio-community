import { randomUUID } from 'node:crypto';
import {
  calendarBook,
  calendarFields,
  calendarPreview,
  type CalendarBook,
  type CalendarFields,
  type CalendarItem,
  type CalendarPreview,
} from '../shared/editorial-calendar';
import { suggestLaunchDates } from '../shared/calendar-suggestions';
import type { StoredLaunchPlan } from '../shared/launch-plan';
import type { StoredStrategy } from '../shared/strategy';
import type { StorageDomainHandle, StorageDomainService } from './platform';

export const calendarSpec = {
  name: 'dsh_studio_editorial_calendar',
  version: 1,
  tables: { calendars: { valueSchema: calendarBook } },
} as const;
const keys = calendarFields.keyof().options;
const fieldsOf = (row: CalendarItem): CalendarFields =>
  calendarFields.parse(Object.fromEntries(keys.map((key) => [key, row[key]])));

function checkLinks(value: CalendarFields, strategy: StoredStrategy | null) {
  if (value.axisId && !strategy?.strategy.axes.some((axis) => axis.active && axis.id === value.axisId))
    throw Error('请为排期选择当前账号的启用主轴');
  if (
    value.columnId &&
    !strategy?.strategy.columns.some(
      (column) => column.active && column.id === value.columnId && column.axisId === value.axisId,
    )
  )
    throw Error('栏目须属于所选主轴');
}

function reconcile(book: CalendarBook, source: StoredLaunchPlan) {
  const existing = new Map(
    book.items.filter((row) => row.source?.planId === source.id).map((row) => [row.source!.articleId, row]),
  );
  const items = new Map(book.items.map((row) => [row.id, row]));
  const changes: CalendarPreview['changes'] = [];
  let versionOnly = 0;
  const slots = suggestLaunchDates(source.plan);
  source.plan.articles.forEach((article, index) => {
    const previous = existing.get(article.id);
    existing.delete(article.id);
    if (previous?.source?.planRevision === source.revision && !previous.detached) return;
    const baseline = calendarFields.parse({
      title: article.title,
      axisId: article.axisId,
      columnId: article.columnId,
      ...slots[index],
      notes: '',
      status: 'planning',
      delayed: false,
      order: index + 1,
    });
    const overrides = previous?.overrides ?? [];
    const fields = calendarFields.parse({
      ...baseline,
      ...Object.fromEntries(overrides.map((key) => [key, previous![key]])),
    });
    const next: CalendarItem = {
      ...fields,
      id: previous?.id ?? randomUUID(),
      account_id: book.account_id,
      source: { planId: source.id, planRevision: source.revision, articleId: article.id },
      detached: false,
      articleId: previous?.articleId ?? null,
      taskId: previous?.taskId ?? null,
      baseline,
      overrides,
    };
    items.set(next.id, next);
    if (previous && !previous.detached && keys.every((key) => previous.baseline?.[key] === baseline[key])) {
      versionOnly++;
      return;
    }
    changes.push({
      kind: previous ? 'update' : 'add',
      articleId: article.id,
      title: article.title,
      before: previous ? fieldsOf(previous) : null,
      after: fields,
      suggested: baseline,
      preserved: overrides,
    });
  });
  for (const row of existing.values()) {
    if (row.detached && row.source!.planRevision === source.revision) continue;
    const fields = fieldsOf(row);
    if (row.detached) versionOnly++;
    else
      changes.push({
        kind: 'removed',
        articleId: row.source!.articleId,
        title: row.title,
        before: fields,
        after: fields,
        suggested: fields,
        preserved: row.overrides,
      });
    items.set(row.id, { ...row, source: { ...row.source!, planRevision: source.revision }, detached: true });
  }
  const preview = calendarPreview.parse({
    planId: source.id,
    planRevision: source.revision,
    revision: book.revision,
    versionOnly,
    changes,
  });
  return { preview, items: [...items.values()] };
}

export class EditorialCalendarStore {
  private handle?: Promise<StorageDomainHandle>;
  constructor(private readonly domains: StorageDomainService) {}
  private async table() {
    if (!this.handle) {
      this.handle = this.domains.open(calendarSpec);
      void this.handle.catch(() => {
        this.handle = undefined;
      });
    }
    return (await this.handle).table('calendars');
  }
  async read(id: string, expectedRevision?: number): Promise<CalendarBook> {
    const raw = (await this.table()).get(id);
    const book = raw === undefined ? { account_id: id, revision: 0, items: [] } : calendarBook.parse(raw);
    if (book.account_id !== id || book.items.some((row) => row.account_id !== id))
      throw Error('排期归属校验失败');
    if (expectedRevision !== undefined && book.revision !== expectedRevision)
      throw Error('排期版本已更新，请重新读取并核对修改');
    return book;
  }
  async save(
    book: CalendarBook,
    id: string | undefined,
    fields: CalendarFields,
    strategy: StoredStrategy | null,
  ) {
    const row = book.items.find((item) => item.id === id);
    if (id && !row) throw Error('当前账号没有该排期');
    if (!row || row.axisId !== fields.axisId || row.columnId !== fields.columnId)
      checkLinks(fields, strategy);
    const changed = keys.filter((key) => row?.[key] !== fields[key]);
    if (row && !changed.length) return book;
    if (changed.includes('axisId') || changed.includes('columnId')) changed.push('axisId', 'columnId');
    const next: CalendarItem = row
      ? { ...row, ...fields, overrides: row.source ? [...new Set([...row.overrides, ...changed])] : [] }
      : {
          ...fields,
          id: randomUUID(),
          account_id: book.account_id,
          overrides: [],
          source: null,
          detached: false,
          articleId: null,
          taskId: null,
          baseline: null,
        };
    return this.commit(
      book,
      row ? book.items.map((item) => (item.id === row.id ? next : item)) : [...book.items, next],
    );
  }
  sync(
    book: CalendarBook,
    source: StoredLaunchPlan | null,
    planId: string,
    revision: number,
    apply: boolean,
  ) {
    if (
      !source ||
      source.status !== 'confirmed' ||
      source.id !== planId ||
      source.revision !== revision ||
      source.account_id !== book.account_id
    )
      throw Error('请重新读取当前账号最新的已确认起号计划');
    const { preview, items } = reconcile(book, source);
    if (!apply) return preview;
    return preview.changes.length || preview.versionOnly ? this.commit(book, items) : book;
  }
  private async commit(previous: CalendarBook, items: CalendarItem[]) {
    const next = calendarBook.parse({ ...previous, revision: previous.revision + 1, items });
    await (await this.table()).put(next.account_id, next);
    return next;
  }
  async close() {
    if (this.handle) await (await this.handle).close();
  }
}
