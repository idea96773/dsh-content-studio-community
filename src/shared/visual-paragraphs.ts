export interface V3ArticleParagraph {
  /** 1-based paragraph index for human-readable visual placement (P1, P2, ...) */
  index: number;
  /** Optional section heading immediately preceding this paragraph */
  heading?: string;
  /** Clean paragraph body text (Markdown image lines excluded) */
  text: string;
  /** Concise unique-ish anchor phrase for legacy fallback & display */
  anchorText: string;
  /** 0-based inclusive line range in source Markdown */
  lineStart: number;
  lineEnd: number;
  /** Image IDs currently inserted immediately after this paragraph */
  insertedImageIds: string[];
}

export interface V3SlotPlacementInfo {
  state: 'anchored' | 'needs-confirmation';
  paragraphIndex: number | null;
  candidates: number[];
}

const IMAGE_LINE_RE = /^!\[[^\]]*\]\(([^)\s]+)\)\s*$/;
const H1_RE = /^#\s+.+$/;
const SECTION_HEADING_RE = /^#{2,4}\s+(.+)$/;
const BOLD_HEADING_RE = /^\*\*([^*\n]{3,40})\*\*$/;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractVisualParagraphs(markdown: string): V3ArticleParagraph[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const paragraphs: V3ArticleParagraph[] = [];
  let pendingHeading: string | undefined;
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed || H1_RE.test(trimmed)) {
      i += 1;
      continue;
    }

    const imgMatch = trimmed.match(IMAGE_LINE_RE);
    if (imgMatch) {
      if (paragraphs.length > 0) {
        paragraphs[paragraphs.length - 1].insertedImageIds.push(imgMatch[1]);
      }
      i += 1;
      continue;
    }

    const secMatch = trimmed.match(SECTION_HEADING_RE);
    if (secMatch?.[1]) {
      pendingHeading = secMatch[1].replace(/[*`]/g, '').trim();
      i += 1;
      continue;
    }

    const boldMatch = trimmed.match(BOLD_HEADING_RE);
    if (boldMatch?.[1]) {
      pendingHeading = boldMatch[1].trim();
      i += 1;
      continue;
    }

    const lineStart = i;
    const chunk: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (!cur || H1_RE.test(cur) || IMAGE_LINE_RE.test(cur) || SECTION_HEADING_RE.test(cur) || BOLD_HEADING_RE.test(cur)) {
        break;
      }
      chunk.push(cur);
      i += 1;
    }
    const lineEnd = i - 1;
    const text = chunk.join(' ').trim();
    if (!text) continue;

    const cleanAnchor = (pendingHeading || text.replace(/[*`_>#]/g, '').trim()).slice(0, 60);
    paragraphs.push({
      index: paragraphs.length + 1,
      ...(pendingHeading ? { heading: pendingHeading } : {}),
      text,
      anchorText: cleanAnchor,
      lineStart,
      lineEnd,
      insertedImageIds: [],
    });
    pendingHeading = undefined;
  }

  // Fallback when markdown only has headings or a single non-empty block
  if (paragraphs.length === 0) {
    const fallbackIdx = lines.findIndex((l) => l.trim().length > 0 && !IMAGE_LINE_RE.test(l.trim()));
    if (fallbackIdx !== -1) {
      const text = lines[fallbackIdx].replace(/^#+\s*/, '').trim();
      paragraphs.push({
        index: 1,
        text,
        anchorText: text.slice(0, 60),
        lineStart: fallbackIdx,
        lineEnd: fallbackIdx,
        insertedImageIds: [],
      });
    }
  }

  return paragraphs;
}

function overlapScore(haystack: string, needle: string): number {
  const a = haystack.toLowerCase();
  const b = needle.toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, '');
  if (!b) return 0;
  if (a.includes(b)) return 100 + b.length;
  let score = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bigram = b.slice(i, i + 2);
    if (a.includes(bigram)) score += 2;
  }
  return score;
}

export function resolveSlotPlacement(
  paragraphs: readonly V3ArticleParagraph[],
  slot: {
    order: number;
    title: string;
    insertAfter: string;
    insertAfterIndex?: number;
    imageId?: string;
    insertedInMarkdown?: boolean;
  },
): V3SlotPlacementInfo {
  if (paragraphs.length === 0) {
    return { state: 'needs-confirmation', paragraphIndex: null, candidates: [] };
  }

  // 1. If the bound image is already inserted in markdown, honor its exact visual paragraph!
  if (slot.imageId) {
    const owner = paragraphs.find((p) => p.insertedImageIds.includes(slot.imageId!));
    if (owner) {
      return { state: 'anchored', paragraphIndex: owner.index, candidates: [owner.index] };
    }
  }

  // 2. If user explicitly placed by paragraph index and it is still within bounds
  if (slot.insertAfterIndex && slot.insertAfterIndex >= 1 && slot.insertAfterIndex <= paragraphs.length) {
    return { state: 'anchored', paragraphIndex: slot.insertAfterIndex, candidates: [slot.insertAfterIndex] };
  }

  // 3. Match anchor text against headings & paragraph text
  const anchor = slot.insertAfter.trim();
  if (anchor) {
    const exactMatches = paragraphs.filter(
      (p) => (p.heading && p.heading.includes(anchor)) || p.text.includes(anchor),
    );
    if (exactMatches.length === 1) {
      return { state: 'anchored', paragraphIndex: exactMatches[0].index, candidates: [exactMatches[0].index] };
    }
    if (exactMatches.length > 1) {
      return {
        state: 'needs-confirmation',
        paragraphIndex: null,
        candidates: exactMatches.slice(0, 3).map((p) => p.index),
      };
    }
  }

  // 4. Rank nearby candidate paragraphs by semantic overlap + natural article position
  const queryText = [anchor, slot.title].filter(Boolean).join(' ');
  const ranked = paragraphs
    .map((p) => ({
      index: p.index,
      score: overlapScore(`${p.heading ?? ''} ${p.text}`, queryText),
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  const fallbackIdx = Math.min(
    paragraphs.length,
    Math.max(1, Math.round((slot.order / 3) * paragraphs.length)),
  );
  const candidates = ranked.filter((r) => r.score > 0).slice(0, 3).map((r) => r.index);
  if (!candidates.includes(fallbackIdx)) candidates.push(fallbackIdx);

  return {
    state: 'needs-confirmation',
    paragraphIndex: null,
    candidates: candidates.slice(0, 3),
  };
}

export function insertImageAfterParagraph(
  markdown: string,
  paragraphIndex: number,
  caption: string,
  imageId: string,
  previousImageId?: string,
): { markdown: string; anchorText: string } {
  const safeCaption = caption.replace(/[\r\n[\]]/g, ' ').trim() || '正文配图';
  const imgLine = `![${safeCaption}](${imageId})`;

  let body = markdown.replace(/\r\n?/g, '\n');
  for (const id of new Set([imageId, previousImageId])) {
    if (id && body.includes(`(${id})`)) {
      const re = new RegExp(`\\n*!\\[[^\\]]*\\]\\(${escapeRegExp(id)}\\)\\n*`, 'g');
      body = body.replace(re, '\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
    }
  }

  const paragraphs = extractVisualParagraphs(body);
  const target = paragraphs.find((p) => p.index === paragraphIndex);
  if (!target) {
    throw Error(`未找到第 ${paragraphIndex} 段，请刷新正文后再选择插入位置`);
  }

  const lines = body.split('\n');
  const insertAt = target.lineEnd + 1;
  lines.splice(insertAt, 0, '', imgLine, '');
  const nextMarkdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  return { markdown: nextMarkdown, anchorText: target.anchorText };
}
