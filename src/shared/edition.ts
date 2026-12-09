import { generalMethods } from './general-methods';
export const editionRules = generalMethods.rules;
export const editionCards = editionRules.formulaCards;
export const voiceNames: string[] = [];
export const editionTitle = {
  label:'通用标题', shortName:'通用标题',sourceLabel:'内置通用方法',
  skillId:null,envVar:'DSH_TITLE_FEISHU_PROMPT_PATH',
  suitableTrack:'通用内容创作',summary:'从读者问题与可验证材料形成不同选题角度。',
  outputRule:'15 个候选标题 · 5 个推荐 · 3 组对照',
};
