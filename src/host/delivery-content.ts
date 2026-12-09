import { createHash } from 'node:crypto';
import type { ArticleDetail } from '../shared/contract';
import { platformNames, type DeliveryDraft, type Platform, type ReviewFields } from '../shared/delivery';
import type { ConvertInput } from '../render/convert';

export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function sourceVersion(article: Pick<ArticleDetail,'id'|'title'|'digest'|'markdown'|'theme'|'updatedAt'> & Partial<ArticleDetail>) {
  return hash(['content-v2',article.id,article.title,article.digest,article.markdown,article.contentAt ?? article.updatedAt,
    article.lastRunId ?? null,article.coverImageId ?? null,article.bodyImageIds ?? []]);
}
export function qualityFindings(article: ArticleDetail) {
  const lines = article.markdown.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  const findings = [];
  const checks: [string, RegExp][] = [
    ['数字或比例', /\d+(?:\.\d+)?\s*(?:%|％|倍|人|例|天|周|月|年|mg|毫克)/i],
    ['疗效或绝对化表达', /治愈|逆转|根治|保证|特效|百分之百/],
    ['引文或出处', /https?:\/\/|参考文献|来源|指南|研究显示/],
    ['疑似联系方式', /1[3-9]\d{9}|[\w.+-]+@[\w.-]+\.\w+/],
  ];
  for (const [label, pattern] of checks) {
    for (const line of lines.filter(value => pattern.test(value)).slice(0, 5)) {
      findings.push({ label, excerpt: line.slice(0, 300) });
    }
  }
  return findings;
}
export function checkReview(article: ArticleDetail, fields: ReviewFields, structuredEvidence = false) {
  if (fields.decision !== 'approved') {
    if (!fields.note) throw Error('请说明待修改或待判断的问题');
    return;
  }
  if (!article.title.trim() || !article.markdown.trim()) throw Error('母稿仍缺少标题或正文');
  if (!Object.values(fields.checks).every(Boolean) || !fields.medicalSigned || (!fields.claims.length && !structuredEvidence))
    throw Error('通过前请完成质量核对、登记事实与来源，并由人工签核医学内容及边界');
}
export function deriveFields(article: ArticleDetail, platform: Platform) {
  const body = article.markdown.trim().replace(/^#\s+([^\n]+)\n+/, (whole, heading: string) =>
    heading.trim() === article.title.trim() ? '' : whole).trim();
  const title = article.title;
  if (platform === 'wechat') return { title, body, tags: [], originalLink: '' };

  // Keep whole paragraphs (including numerical caveats and citations) together.
  const sections = body.split(/(?=^#{2,4}\s+)/m).map(part => {
    const heading = part.match(/^#{2,4}\s+([^\n]+)(?:\n|$)/);
    return { heading: heading?.[1].trim() ?? '', text: (heading ? part.slice(heading[0].length) : part).trim() };
  }).filter(part => part.heading || part.text);
  const paragraphs = sections[0] && !sections[0].heading ? sections.shift()!.text.split(/\n\s*\n/) : [];
  const lead = article.digest.trim() || paragraphs.shift() || '';
  if (paragraphs[0] === lead) paragraphs.shift();
  const detail = paragraphs.join('\n\n');
  if (platform === 'toutiao') {
    const parts = sections.map(section => '**' + section.heading + '**\n\n' + section.text);
    return { title, body: [lead && '> ' + lead, detail, ...parts].filter(Boolean).join('\n\n') || body, tags: [], originalLink: '' };
  }
  if (platform === 'zhihu') {
    const questions = sections.map(section => {
      const question = /[？?]$/.test(section.heading) ? section.heading : '关于「' + section.heading + '」，具体有什么说明？';
      return '### ' + question + '\n\n' + section.text;
    });
    return { title: /[？?]$/.test(title) ? title : '如何理解「' + title + '」？',
      body: [lead && '## 简要回答\n\n' + lead, detail && '## 展开来看\n\n' + detail, ...questions].filter(Boolean).join('\n\n') || body,
      tags: [], originalLink: '' };
  }
  const points = sections.map((section, i) => '### ' + (i + 1) + '. ' + section.heading + '\n\n' + section.text);
  return { title: title + '｜阅读笔记', body: [lead, detail, ...points].filter(Boolean).join('\n\n') || body,
    tags: ['阅读笔记'], originalLink: '' };
}
export const rewriteInstructions: Record<Platform, string> = {
  wechat: '改写为有连贯导语和小标题的公众号长文，保留引用和事实边界。',
  toutiao: '改写为今日头条信息流文章。导语交代读者关心的事实，分段说明关键细节、证据与适用范围。',
  zhihu: '改写为知乎回答。先直接回答提问，再解释依据，区分已知结论、例外与不确定性。',
  xhs: '改写为易收藏的小红书阅读笔记。按场景拆分要点，保留条件、数字和出处。',
};
export async function exportDraft(draft: DeliveryDraft, format: 'html' | 'markdown', article: ArticleDetail,
  render: (input: ConvertInput) => Promise<string>) {
  if (format === 'html' && draft.platform !== 'wechat') throw Error('微信排版 HTML 仅适用于公众号稿');
  const link = draft.originalLink && (draft.platform === 'toutiao' ? '延伸阅读' : '参考与延伸阅读') + '：' + draft.originalLink;
  const body = [draft.body, link, draft.tags.map(tag => '#' + tag).join(' ')].filter(Boolean).join('\n\n');
  const markdown = '# ' + draft.title + '\n\n' + body + '\n';
  const safeName = draft.title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 64);
  const html = format === 'html';
  return { filename: platformNames[draft.platform] + '-' + safeName + (html ? '.html' : '.md'),
    content: html ? await render({ markdown, theme: article.theme, title: draft.title, digest: article.digest }) : markdown, mime: html ? 'text/html' : 'text/markdown' };
}
