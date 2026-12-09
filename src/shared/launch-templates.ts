import { launchOptions } from './launch-plan';
import type { LaunchArticle, LaunchPlan } from './launch-plan';
import type { Strategy } from './strategy';

export const LAUNCH_TEMPLATES={
  single:{label:'单账号深耕',version:'general-1',scope:'按栏目权重分配读者问题。'},
  matrix:{label:'矩阵角色运营',version:'general-1',scope:'围绕指定角色的关注点生成计划。'},
} as const;
export function currentTemplateReplacement(source?: LaunchPlan['source'], previous?: LaunchPlan['source']) {
  if (!source || source.template === 'manual') return null;
  const template = LAUNCH_TEMPLATES[source.template];
  if (source.version === template.version ||
      (source.template === previous?.template && source.version === previous.version)) return null;
  return template;
}

export const MATRIX_ROLES=[
  {id:'news',label:'行业动态'},{id:'start',label:'入门指南'},{id:'case',label:'实践记录'},
  {id:'decision',label:'选择比较'},{id:'team',label:'团队协作'},
] as const;
export type MatrixRole=typeof MATRIX_ROLES[number]['id'];
export function inferMatrixRole(strategy:Strategy):MatrixRole{
  return MATRIX_ROLES.find(item=>item.label===strategy.source.role || item.id===strategy.source.role)?.id ?? 'news';
}
function assignColumns(strategy: Strategy, count: number, preferred: readonly string[], keepTopicColumns: boolean) {
  const axes = strategy.axes.filter(axis => axis.active && axis.percent > 0).map(axis => ({
    ...axis,
    columns: strategy.columns.filter(column => column.active && column.axisId === axis.id),
    assigned: 0,
  })).filter(axis => axis.columns.length);
  if (!axes.length) throw new Error('请先在账号策略中为占比大于零的启用主轴配置至少一个启用栏目。');
  const weight = axes.reduce((total, axis) => total + axis.percent, 0);
  return Array.from({ length: count }, (_, index) => {
    const remaining = (axis: (typeof axes)[number]) => count * axis.percent / weight - axis.assigned;
    const preferredAxis = axes.find(axis =>
      (keepTopicColumns || remaining(axis) >= 1) &&
      axis.columns.some(column => column.id === preferred[index]),
    );
    const axis = preferredAxis ?? axes.reduce((best, next) =>
      remaining(next) > remaining(best) ? next : best,
    );
    const column = axis.columns.find(candidate => candidate.id === preferred[index]) ??
      axis.columns[axis.assigned % axis.columns.length];
    axis.assigned++;
    return column;
  });
}

type Template = keyof typeof LAUNCH_TEMPLATES;
type Options = Pick<LaunchPlan, 'cycleDays' | 'startDate' | 'weeklyFrequency' | 'articleCount'>;

export function buildLaunchTemplate(
  template: Template, strategy: Strategy, options: Options, role = inferMatrixRole(strategy),
): LaunchPlan {
  const { cycleDays, startDate, weeklyFrequency, articleCount } = options;
  const settings = launchOptions.parse({ cycleDays, startDate, weeklyFrequency, articleCount });
  const stages=['入门','实践','对照与复盘'];
  const roleLabel=MATRIX_ROLES.find(item=>item.id===role)?.label;
  if(!roleLabel)throw Error('请选择当前账号的角色');
  const questions=['要从哪里开始？','如何判断结果？','哪些条件容易被忽略？','下一次会怎样调整？'];
  const articles:LaunchArticle[]=assignColumns(strategy,articleCount,[],false).map((column,index)=>({
    id:crypto.randomUUID(),title:column.name+' · '+questions[index%questions.length],
    axisId:column.axisId,columnId:column.id,readers:strategy.readers,
    angle:(template==='matrix'?roleLabel+' · ':'')+column.direction,
    objective:'回答一个可验证的读者问题',evidence:'核对原始资料、案例授权及时间范围',
    format:'图文',stage:stages[Math.floor(index*stages.length/articleCount)],status:'planned',
  }));
  return {...settings,goal:strategy.goals||strategy.value,stages,instructions:'结合素材和反馈逐篇调整。',
    source:{template,version:LAUNCH_TEMPLATES[template].version,mode:'template'},articles};
}
