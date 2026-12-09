export const DEFAULT_LAYOUT_THEME = 'studio-essay';
export const availableLayoutThemes = [
  {id:DEFAULT_LAYOUT_THEME,name:'随笔 · 连续阅读',color:'#18594d'},
  {id:'studio-manual',name:'手册 · 分步阅读',color:'#275581'},
];
export function isAvailableLayoutTheme(id: unknown): id is string {
  return availableLayoutThemes.some(theme=>theme.id===id);
}
export function defaultForNewManuscript(configured:string) {
  return isAvailableLayoutTheme(configured) ? configured : DEFAULT_LAYOUT_THEME;
}
