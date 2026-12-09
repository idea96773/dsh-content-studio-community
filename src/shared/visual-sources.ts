/** Links in prose and Markdown, retaining balanced parentheses in publisher URLs. */
export function sourceParts(text: string) {
  const parts: { text: string; href?: string }[] = [];
  let offset = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`\[\]，。；！？、（）【】]+/giu)) {
    let raw = match[0].replace(/[.,;!?]+$/u, '');
    const unpaired = [...raw].reduce((n, ch) => n + Number(ch === ')') - Number(ch === '('), 0);
    for (let i = 0; i < unpaired && raw.endsWith(')'); i++) raw = raw.slice(0, -1);
    if (match.index > offset) parts.push({ text: text.slice(offset, match.index) });
    let href: string | undefined;
    try {
      const url = new URL(raw);
      const host = url.hostname.replace(/\.$/u, '');
      if (host.includes('.') && !url.password && !url.username && !url.port &&
          !/^[\d.]+$|(?:^|\.)(?:localhost|internal|local|home\.arpa)$/iu.test(host) && !raw.includes('\\')) href = url.href;
    } catch { /* Keep malformed references as plain text. */ }
    parts.push({ text: raw, href });
    offset = match.index + raw.length;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
}

export function manuscriptSourceHint(hint: string, markdown: string) {
  const allowed = new Set(sourceParts(markdown).flatMap(p => p.href ? [p.href] : []));
  return sourceParts(hint).map(p => /^https?:\/\//iu.test(p.text) && (!p.href || !allowed.has(p.href))
    ? '（请按机构和原文标题检索）' : p.text).join('');
}
