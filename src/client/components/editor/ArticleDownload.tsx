import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { libraryArticleSource } from '@/shared/library-article';
import type { ArticleDetail } from '@/shared/contract';
import type { WewriteRpc } from '../../lib/rpc';
import { htmlDocument, saveFile } from '../../studio/VisualArticle';

export function ArticleDownload({ article, rpc, finishEdits, trial, previewIssue }: {
  article: ArticleDetail;
  rpc: WewriteRpc;
  finishEdits: () => Promise<ArticleDetail> | undefined;
  trial: boolean;
  previewIssue: string;
}) {
  const request = useRef<AbortController>();
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const source = libraryArticleSource(article.id);

  useEffect(() => {
    setExporting(false);
    setError('');
    return () => {
      request.current?.abort();
      request.current = undefined;
    };
  }, [article.id, rpc]);

  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setExporting(true);
    setError('');
    try {
      const saved = await finishEdits();
      if (controller.signal.aborted) return;
      const proof = await rpc.call<{ html: string; missingImages?: number }>('article/preview', { id: article.id }, controller.signal);
      if (controller.signal.aborted) return;
      if (proof.missingImages) throw Error(proof.missingImages + ' 处配图没有本地快照，请修正后再导出。');
      const title = saved?.title ?? article.title;
      const html = htmlDocument(proof.html, title, Boolean(source));
      saveFile(new Blob([html], { type: 'text/html;charset=utf-8' }), title + '.html');
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setExporting(false);
      }
    }
  }

  return (
    <div className="ww-editor-download">
      <Button variant="outline" size="sm" data-testid="ww-download-html" disabled={exporting} onClick={() => void download()}>
        {exporting ? '正在下载…' : trial ? '下载已应用排版 HTML' : '下载带图 HTML'}
      </Button>
      <small>本地校样{source ? ' · 资料 v'+source.version : ''}</small>
      {(error || previewIssue) && <span role="alert">{error || previewIssue}</span>}
    </div>
  );
}
