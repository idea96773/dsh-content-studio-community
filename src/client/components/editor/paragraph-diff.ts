/** Paragraph positions are one-based in their respective manuscripts. */
export interface ParagraphChange {
  kind: 'same' | 'delete' | 'insert';
  text: string;
  before?: number;
  after?: number;
}

function paragraphs(markdown: string): string[] {
  return markdown.replace(/\r\n?/g, '\n').split(/\n(?:[^\S\n]*\n)+/).filter(part => part.trim().length > 0);
}

type Match = [before: number, after: number];

/** Patience anchors are the longest ordered subsequence of unique matches. */
function uniqueAnchors(before: string[], start: number, left: number, positions: Map<string, number[]>): Match[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (let i = start; i < left; i++) {
    if (seen.has(before[i])) repeated.add(before[i]);
    seen.add(before[i]);
  }
  const chain: { pair: Match; previous: number }[] = [];
  const tails: number[] = [];
  for (let i = start; i < left; i++) {
    const occurrences = positions.get(before[i]);
    if (repeated.has(before[i]) || occurrences?.length !== 1) continue;
    const right = occurrences[0];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (chain[tails[mid]].pair[1] < right) lo = mid + 1;
      else hi = mid;
    }
    chain.push({ pair: [i, right], previous: lo ? tails[lo - 1] : -1 });
    tails[lo] = chain.length - 1;
  }
  const anchors: Match[] = [];
  for (let index = tails.at(-1) ?? -1; index >= 0; index = chain[index].previous) anchors.push(chain[index].pair);
  return anchors.reverse();
}

/** Use an exact LCS for ordinary edits. Bound its matrix for book-length imports. */
function matchingUnits(before: string[], after: string[]): Match[] {
  let start = 0;
  let left = before.length;
  let right = after.length;
  const matches: Match[] = [];
  while (start < left && start < right && before[start] === after[start]) {
    matches.push([start, start]);
    start++;
  }
  while (left > start && right > start && before[left - 1] === after[right - 1]) {
    left--;
    right--;
  }
  const width = right - start + 1;
  if (left > start && right > start) {
    if ((left - start + 1) * width <= 500_000) {
      const lengths = new Uint32Array((left - start + 1) * width);
      for (let i = left - 1; i >= start; i--) {
        for (let j = right - 1; j >= start; j--) {
          const k = (i - start) * width + j - start;
          lengths[k] = before[i] === after[j]
            ? 1 + lengths[k + width + 1]
            : Math.max(lengths[k + width], lengths[k + 1]);
        }
      }
      let i = start;
      let j = start;
      while (i < left && j < right) {
        if (before[i] === after[j]) {
          matches.push([i++, j++]);
        } else {
          const k = (i - start) * width + j - start;
          if (lengths[k + width] >= lengths[k + 1]) i++;
          else j++;
        }
      }
    } else {
      // Retain ordered anchors without allocating a quadratic matrix. Each
      // occurrence is consumed at most once, including repeated paragraphs.
      const positions = new Map<string, number[]>();
      for (let j = right - 1; j >= start; j--) {
        const list = positions.get(after[j]);
        if (list) list.push(j);
        else positions.set(after[j], [j]);
      }
      const anchors = uniqueAnchors(before, start, left, positions);
      anchors.push([left, right]);
      let i = start;
      let next = start;
      for (const [bound, ceiling] of anchors) {
        for (; i < bound; i++) {
          const list = positions.get(before[i]);
          while (list?.length && list[list.length - 1] < next) list.pop();
          const j = list?.at(-1);
          if (j !== undefined && j < ceiling) {
            matches.push([i, j]);
            next = j + 1;
          }
        }
        if (bound < left) matches.push([bound, ceiling]);
        i = bound + 1;
        next = ceiling + 1;
      }
    }
  }
  for (let i = left, j = right; i < before.length; i++, j++) matches.push([i, j]);
  return matches;
}

export function paragraphDiff(oldMarkdown: string, currentMarkdown: string): ParagraphChange[] {
  return diffUnits(paragraphs(oldMarkdown), paragraphs(currentMarkdown));
}

export function diffUnits(before: string[], after: string[]): ParagraphChange[] {
  const rows: ParagraphChange[] = [];
  let i = 0;
  let j = 0;
  const anchors = matchingUnits(before, after);
  anchors.push([before.length, after.length]);
  for (const [left, right] of anchors) {
    while (i < left) rows.push({ kind: 'delete', text: before[i], before: ++i });
    while (j < right) rows.push({ kind: 'insert', text: after[j], after: ++j });
    if (i < before.length) rows.push({ kind: 'same', text: before[i], before: ++i, after: ++j });
  }
  return rows;
}
