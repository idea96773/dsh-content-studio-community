import type { RenderHealth } from '../shared/render-health';

/** Inspect generated fragments only. This diagnostic never fetches URLs or authorizes HTML. */
export function renderHealth(html: string): RenderHealth {
  const health: RenderHealth = {base64ImageCount:0,base64TotalBytes:0,externalImageCount:0,externalLinkCount:0,lintErrors:[],lintWarnings:[]};
  for (const [,src] of html.matchAll(/<img\b[^>]*?\ssrc="([^"]*)"/gi)) {
    const data = /^data:image\/[\w.+-]+;base64,([\w+/]*={0,2})$/i.exec(src);
    if (data) {
      health.base64ImageCount++;
      health.base64TotalBytes += Math.floor(data[1].replace(/=+$/, '').length * 3 / 4);
    } else if (/^https:\/\//i.test(src)) health.externalImageCount++;
    else if (!health.lintErrors.includes('unsupported-image-source')) health.lintErrors.push('unsupported-image-source');
  }
  health.externalLinkCount = [...html.matchAll(/<a\b[^>]*?\shref="https?:\/\//gi)].length;
  if (/<(?:script|iframe|style|form|object|embed|link)\b/i.test(html)) health.lintErrors.push('unsupported-element');
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) health.lintErrors.push('event-attribute');
  if (health.base64ImageCount) health.lintWarnings.push('verify-pasted-images');
  if (health.externalImageCount) health.lintWarnings.push('network-image');
  return health;
}
