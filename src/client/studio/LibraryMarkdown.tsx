import type { ReactNode } from 'react';
import { Icon } from '../components/Icon';

type MdBlock =
  | { kind: 'h'; level: 1 | 2 | 3; text: string }
  | { kind: 'p'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'img'; alt: string; src: string };

function parseBlocks(markdown: string): MdBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      blocks.push({ kind: 'img', alt: imgMatch[1].trim() || '文章配图', src: imgMatch[2].trim() });
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ kind: 'h', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim()) &&
      !/^!\[([^\]]*)\]\(([^)]+)\)$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ kind: 'p', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInline(text: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const regex = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) tokens.push(text.slice(last, match.index));
    if (match[2] !== undefined) tokens.push(<strong key={key++}>{match[2]}</strong>);
    else if (match[3] !== undefined) tokens.push(<code key={key++}>{match[3]}</code>);
    last = match.index + match[0].length;
  }
  if (last < text.length) tokens.push(text.slice(last));
  return tokens;
}

export function LibraryMarkdown({ text, expanded, onExpand }: {
  text: string;
  expanded: boolean;
  onExpand(): void;
}) {
  const trimmed = text.trim();
  const limit = 2600;
  const truncated = !expanded && trimmed.length > limit;
  const source = truncated ? trimmed.slice(0, limit) : trimmed;
  const blocks = parseBlocks(source);

  return (
    <article className="lb-md" aria-label="素材正文预览">
      {blocks.map((block, index) => {
        if (block.kind === 'h') {
          if (block.level === 1) return <h3 key={index} className="lb-md-h1">{renderInline(block.text)}</h3>;
          if (block.level === 2) return <h4 key={index} className="lb-md-h2">{renderInline(block.text)}</h4>;
          return <h5 key={index} className="lb-md-h3">{renderInline(block.text)}</h5>;
        }
        if (block.kind === 'quote') return <blockquote key={index}>{renderInline(block.text)}</blockquote>;
        if (block.kind === 'ul') {
          return <ul key={index}>{block.items.map((item, n) => <li key={n}>{renderInline(item)}</li>)}</ul>;
        }
        if (block.kind === 'ol') {
          return <ol key={index}>{block.items.map((item, n) => <li key={n}>{renderInline(item)}</li>)}</ol>;
        }
        if (block.kind === 'img') {
          return (
            <div key={index} className="lb-md-img-ref">
              <Icon name="image" size={16} />
              <span>{block.alt}</span>
              <code>{block.src}</code>
            </div>
          );
        }
        return <p key={index}>{renderInline(block.text)}</p>;
      })}
      {truncated && (
        <button type="button" className="lb-md-more" onClick={onExpand}>
          展开完整正文（共 {trimmed.length.toLocaleString('zh-CN')} 字）
        </button>
      )}
    </article>
  );
}
