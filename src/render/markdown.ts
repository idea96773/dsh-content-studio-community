/** 移除旧稿编辑锚点（HTML 注释块与整行两种形态；emoji 以转义书写，源码不落字面）。 */
export function stripInternalMarkers(text: string): string {
  return text
    .replace(/<!--\s*\u270F\uFE0F\s*编辑(?:建议|提醒)[\s\S]*?-->/g, '')
    .replace(/^.*\u270F\uFE0F\s*编辑(?:建议|提醒).*$/gm, '');
}
