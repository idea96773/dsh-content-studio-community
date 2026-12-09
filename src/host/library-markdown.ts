import path from 'node:path';
import { decodeManuscript, manuscriptReferences } from '../shared/manuscript-import';
import { FileProblem, isInside, validWindowsPart } from './library-filesystem';

export const imageTypes: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif',
};

export function decodeBody(bytes: Buffer) {
  try { return decodeManuscript(bytes); }
  catch (error) { throw new FileProblem((error as Error).message); }
}

export function readMarkdown(text: string) {
  try { return manuscriptReferences(text); }
  catch (error) { throw new FileProblem((error as Error).message); }
}

export function imageTarget(root: string, article: string, reference: string) {
  let ref: string;
  try { ref = decodeURIComponent(reference.split(/[?#]/u, 1)[0]).trim().replaceAll('\\', '/'); }
  catch { throw new FileProblem('图片路径编码无效'); }
  if (!ref || ref.startsWith('/') || /^[a-z][a-z\d+.\-]*:/iu.test(ref)) {
    throw new FileProblem('已跳过远程或绝对图片地址');
  }
  const parts = ref.split('/');
  if (parts.some(part => part !== '.' && part !== '..' && (!validWindowsPart(part) ||
      Array.from(part).some(c => c.charCodeAt(0) < 32)))) throw new FileProblem('图片路径无效');
  const target = path.resolve(path.dirname(article), ...parts);
  if (!isInside(root, target)) throw new FileProblem('已阻止目录外图片');
  const mime = imageTypes[path.extname(target).toLowerCase()];
  if (!mime) throw new FileProblem('图片格式待支持');
  return { target, mime };
}
