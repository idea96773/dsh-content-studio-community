import type { ReactNode } from 'react';

/**
 * 编辑器底部状态栏信息带（StatusStrip，DESIGN §4.2）。
 * 全等宽：字数 · 门禁分 · 图 N/N · 模型名 + 保存状态（工程编辑风签名）。
 */

export function StatusStrip({ items, saveState, saveError, onRetrySave, onReload }: {
  items: readonly ReactNode[]; saveState: 'idle' | 'saving' | 'saved' | 'error'; saveError?: string;
  onRetrySave: () => void; onReload?: () => void;
}) {
  return (
    <footer className="ww-statusstrip">
      <div className="ww-statusstrip__info">
        {items.map((item, index) => (
          <span key={index} className="ww-statusstrip__item">
            {index > 0 ? <span className="ww-statusstrip__sep">·</span> : null}
            {item}
          </span>
        ))}
      </div>
      <div className="ww-statusstrip__save">
        {saveState === 'saving' ? <span className="cs-save-pill cs-save-pill--busy">保存中…</span> : null}
        {saveState === 'saved' ? <span className="cs-save-pill cs-save-pill--ok">已自动保存</span> : null}
        {saveState === 'error' ? (
          <>
            <span className="ww-statusstrip__save-error" role="alert">{saveError ? '保存失败 · ' + saveError : '保存失败'}</span>
            <button type="button" className="ww-statusstrip__retry" onClick={onRetrySave}>
              重试保存
            </button>
            {onReload && <button type="button" className="ww-statusstrip__retry" onClick={onReload}>重新加载已保存稿</button>}
          </>
        ) : null}
      </div>
    </footer>
  );
}
