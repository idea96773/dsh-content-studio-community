import { parser } from '@lezer/markdown';

/** 只移除管线约定的图片目标；按原文位置截取，保留真实配图、代码示例和其他排版。 */
export function stripPendingImages(markdown: string): string {
  if (!markdown.includes('图片待生成')) return markdown;
  const parts: string[] = [];
  let copied = 0;
  parser.parse(markdown).iterate({
    enter(node) {
      if (node.name !== 'Image') return;
      const url = node.node.getChild('URL');
      if (!url) return;
      const target = markdown.slice(url.from, url.to);
      if (target !== '图片待生成' && target !== '<图片待生成>') return;

      let { from, to } = node;
      const start = markdown.lastIndexOf('\n', from - 1) + 1;
      const restOfLine = /^[ \t]*(?:\r?\n(?:[ \t]*\r?\n)?|$)/.exec(markdown.slice(to));
      if (restOfLine && /^[ \t]*$/.test(markdown.slice(start, from))) {
        from = start;
        to += restOfLine[0].length;
      }
      parts.push(markdown.slice(copied, from));
      copied = to;
      return false;
    },
  });
  return parts.length ? parts.join('') + markdown.slice(copied) : markdown;
}
