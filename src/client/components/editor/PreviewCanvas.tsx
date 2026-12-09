import { Menu } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from '../Icon';
import { ThemePicker, themeName } from './ThemePicker';

export const ZOOM_LEVELS = [
  { id: '100', label: '100%', value: 1 },
  { id: '90', label: '90%', value: 0.9 },
  { id: '75', label: '75%', value: 0.75 },
];

export function PreviewCanvas({
  html, rendering, theme, trialTheme, defaultTheme, layoutRevision, onTrialChange, onApply, zoom, onZoomChange, extraActions,
}: {
  html: string | undefined;
  rendering: boolean;
  theme: string;
  trialTheme?: string;
  defaultTheme?: string;
  layoutRevision?: number;
  onTrialChange: (theme: string | undefined) => void;
  onApply: (theme: string) => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  extraActions?: ReactNode;
}) {
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = trialTheme !== undefined;
  const zoomId = String(Math.round(zoom * 100));

  useEffect(() => {
    if (!open) return;
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onTrialChange(undefined);
        trigger.current?.focus();
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, onTrialChange]);

  const trialling = trialTheme !== undefined && trialTheme !== theme;
  return (
    <section className="ww-preview" aria-label="微信预览画布">
      <div className="ww-preview__bar">
        <div className="ww-preview__bar-lead">
          <strong className="ww-preview__bar-title">微信预览</strong>
          <span
            className={trialling ? 'ww-preview__state ww-preview__state--trial' : 'ww-preview__state'}
            data-testid="ww-preview-layout-state"
          >
            {trialling
              ? '试看中 · 未应用'
              : layoutRevision && layoutRevision > 0
                ? `已应用 · r${layoutRevision}`
                : '本地校样'}
          </span>
        </div>
        <div className="ww-preview__controls">
          {extraActions}
          <Menu
            open={zoomMenuOpen}
            anchor={
              <button type="button" className="ww-preview__zoom" aria-label="预览缩放"
                aria-expanded={zoomMenuOpen} aria-haspopup="menu" onClick={() => setZoomMenuOpen(!zoomMenuOpen)}>
                {zoomId}% <Icon name="chevron-down" size={16} />
              </button>
            }
            items={ZOOM_LEVELS} selectedId={zoomId}
            onSelect={id => {
              setZoomMenuOpen(false);
              const matched = ZOOM_LEVELS.find(item => item.id === id);
              if (matched) onZoomChange(matched.value);
            }}
            onClose={() => setZoomMenuOpen(false)} align="end"
          />
          <button ref={trigger} type="button" className="ww-preview__theme" aria-label="切换排版主题"
            aria-expanded={open} aria-controls={open ? 'ww-theme-picker' : undefined}
            onClick={() => onTrialChange(open ? undefined : theme)}>
            <span className="ww-preview__theme-name">{themeName(theme)}</span><Icon name="chevron-down" size={16} />
          </button>
        </div>
      </div>
      <div className="ww-preview__inner">
        <div className="ww-preview__frame">
          {rendering && <span className="ww-preview__rendering">渲染中…</span>}
          {html === undefined ? (
            <div className="ww-preview__skeleton" aria-hidden="true">
              <span className="ww-preview__skeleton-title" />
              <span className="ww-preview__skeleton-line" />
              <span className="ww-preview__skeleton-line ww-preview__skeleton-line--short" />
            </div>
          ) : (
            <div className="ww-preview__canvas"
              style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'top center' } : undefined}>
              {/* Host-rendered, sanitized article with the current account's available images. */}
              <div className="ww-preview__content" dangerouslySetInnerHTML={{ __html: html }} />
            </div>
          )}
        </div>
        {trialTheme !== undefined && (
          <ThemePicker selected={trialTheme} defaultTheme={defaultTheme} onSelect={onTrialChange}
            onCancel={() => { onTrialChange(undefined); trigger.current?.focus(); }}
            onApply={() => { onApply(trialTheme); trigger.current?.focus(); }} />
        )}
      </div>
    </section>
  );
}
