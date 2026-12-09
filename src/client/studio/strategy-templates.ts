import type { Strategy } from '@/shared/strategy';
export const roles = [
  {name:'行业动态',readers:'关注行业变化的人',focus:'变化及影响'},
  {name:'入门指南',readers:'初学者',focus:'术语与常见疑问'},
  {name:'实践记录',readers:'一线实践者',focus:'流程与案例'},
  {name:'选择比较',readers:'需要做选择的人',focus:'成本和限制'},
  {name:'团队协作',readers:'协作团队',focus:'分工与交接'},
];
export const templateNames={medical:'单账号深耕模板',matrix:'矩阵运营模板',custom:'自定义策划'};
export type TemplateKind = keyof typeof templateNames;
export function blank(): Strategy {
  return {
    position: '',
    readers: '',
    persona: '',
    value: '',
    advantage: '',
    tone: '',
    boundaries: '',
    goals: '',
    axes: [],
    columns: [],
    source: { template: 'custom', version: '1.0', role: '' },
  };
}
export function previewTemplate(kind: TemplateKind, roleIndex = 0): Strategy {
  const s = blank();
  if (kind === 'custom') return s;
  if (kind === 'matrix') {
    const role = roles[roleIndex];
    return {
      ...s,
      position: '面向' + role.readers + '解答' + role.focus + '相关问题',
      readers: role.readers,
      persona: role.name + '内容编辑',
      value: role.focus,
      source: { template: kind, version: 'general-1', role: role.name },
    };
  }
  const axes=[['guide','入门',40],['practice','实践',40],['review','复盘',20]] as const;
  const columns=[['start','第一步','回答入门问题','guide'],['case','实践案例','拆解一个具体过程','practice'],
    ['compare','对照与复盘','比较不同做法的限制','review']];
  return {
    ...s,position:'持续解答读者问题',readers:'希望动手实践的读者',
    persona:'内容编辑',value:'提供可复用的实践经验',tone:'具体、清晰',
    boundaries:'区分事实、意见和推测，注明案例来源',goals:'帮助读者独立完成第一次实践',
    source:{template:kind,version:'general-1',role:''},
    axes: axes.map(([id, name, percent]) => ({ id, name, percent, active: true })),
    columns: columns.map(([id, name, direction, axisId]) => ({
      id,
      name,
      direction,
      axisId,
      active: true,
    })),
  };
}
export function applyTemplate(current: Strategy, next: Strategy): Strategy {
  if (next.source.template === 'matrix')
    return {
      ...current,
      source: next.source,
      position: next.position,
      readers: next.readers,
      persona: next.persona,
      value: next.value,
    };
  const retain = <T extends { id: string; active: boolean }>(older: T[], newer: T[]) => [
    ...newer,
    ...older.filter((o) => !newer.some((n) => n.id === o.id)).map((o) => ({ ...o, active: false })),
  ];
  return {
    ...next,
    axes: retain(current.axes, next.axes),
    columns: retain(current.columns, next.columns),
  };
}
