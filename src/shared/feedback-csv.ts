import { feedbackFields, metricNames, platformNames, type FeedbackFields, type Platform } from './delivery';

export const csvColumns=['平台','渠道','数据来源','统计窗口','发布时间','统计时间',...Object.values(metricNames),'成本','复盘笔记','交付版本ID','指标口径'];
export const feedbackCsvTemplate='\uFEFF'+csvColumns.join(',')+'\r\n';
const required=csvColumns.slice(0,6);

function readCells(source:string) {
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,ended=false;
  function finishCell(){row.push(cell.trim());cell='';ended=false;}
  function finishRow(){finishCell();if(row.some(Boolean))rows.push(row);row=[];}
  for(let i=0;i<source.length;i++){
    const c=source[i];
    if(quoted){
      if(c!=='"'){cell+=c;continue;}
      if(source[i+1]==='"'){cell+='"';i++;continue;}
      quoted=false;ended=true;continue;
    }
    if(c===','){finishCell();continue;}
    if(c==='\r'||c==='\n'){if(c==='\r'&&source[i+1]==='\n')i++;finishRow();continue;}
    if(ended && !/\s/.test(c))throw Error('CSV 引号后存在额外字符');
    if(c==='"' && cell.trim()==='' && !ended){cell='';quoted=true;continue;}
    if(c==='"')throw Error('CSV 字段中的引号需要成对转义');
    cell+=c;
  }
  if(quoted)throw Error('CSV 引号未闭合');
  finishRow();return rows;
}
function parseTime(value:string) {
  const local=value.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if(local){
    const [year,month,day,hour,minute,second]=local.slice(1).map(v=>Number(v??0));
    const d=new Date(year,month-1,day,hour,minute,second);
    if(d.getFullYear()===year && d.getMonth()+1===month && d.getDate()===day && d.getHours()===hour && d.getMinutes()===minute && d.getSeconds()===second)return d.toISOString();
  }else if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)){
    const dt=Date.parse(value);if(Number.isFinite(dt))return new Date(dt).toISOString();
  }
  throw Error('时间须为 YYYY-MM-DD HH:mm 或带时区的 ISO 时间');
}
function numeric(value:string, name:string) {
  if(!value)return undefined;
  const clean=value.replace(/,/g,'');
  if(!/^\d+(?:\.\d+)?$/.test(clean) || (value.includes(',') && !/^\d{1,3}(,\d{3})+(?:\.\d+)?$/.test(value)))throw Error(name+' 不是有效的非负数字');
  return Number(clean);
}
export function parseFeedbackCsv(source:string):FeedbackFields[] {
  if(source.length>1_000_000)throw Error('CSV 最多支持 1 MB');
  const [headers,...rows]=readCells(source.replace(/^\uFEFF/,''));
  if(!headers || required.some(name=>!headers.includes(name)))throw Error('缺少必填表头：'+required.join('、'));
  if(new Set(headers).size!==headers.length)throw Error('CSV 表头重复');
  if(!rows.length || rows.length>300)throw Error('请一次导入 1 至 300 条记录');
  const platformIds=Object.keys(platformNames) as Platform[];
  return rows.map((cells,i)=>{
    try {
      if(cells.length!==headers.length)throw Error('字段数量与表头不符');
      const values=Object.fromEntries(headers.map((col,n)=>[col,cells[n]]));
      const platform=platformIds.find(p=>values['平台']===p || platformNames[p]===values['平台'] || (p==='wechat' && values['平台']==='公众号'));
      if(!platform)throw Error('无法识别发布平台');
      const metrics=Object.fromEntries(Object.entries(metricNames).filter(([,name])=>values[name]).map(([key,name])=>[key,numeric(values[name],name)]));
      const fields=feedbackFields.safeParse({platform,channel:values['渠道'],source:values['数据来源'],window:values['统计窗口'],
        publishedAt:parseTime(values['发布时间']),observedAt:parseTime(values['统计时间']),metrics,...(values['指标口径'] ? {metricBasis:values['指标口径']} : {}),cost:numeric(values['成本'],'成本'),
        note:values['复盘笔记']??'',editionId:values['交付版本ID']||null});
      if(!fields.success)throw Error(fields.error.issues[0].message);
      return fields.data;
    } catch(e){throw Error('第 '+(i+2)+' 行：'+(e instanceof Error?e.message:String(e)));}
  });
}
