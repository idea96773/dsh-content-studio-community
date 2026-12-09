import { useMemo } from 'react';
import { allVisualThemes, articleMarkup, defaultLayout, htmlDocument, specimen, visualThemes } from '../../studio/VisualArticle';
import { Icon } from '../Icon';

const baseThemes = [
  { id: 'professional-clean', name: '经典蓝' },
  { id: 'minimal-gray', name: '极简灰' },
  { id: 'tech-dark', name: '科技暗' },
];

const legacyBaseNames: Record<string, string> = {
  'reader-serif': '暖宋（历史）',
  'compact-mono': '紧凑灰（历史）',
};

export function themeName(id: string) {
  return visualThemes.find(theme => theme.id === id)?.name ?? allVisualThemes.find(theme => theme.id === id)?.name
    ?? baseThemes.find(theme => theme.id === id)?.name
    ?? legacyBaseNames[id]
    ?? id;
}

export function ThemePicker({ selected, defaultTheme, onSelect, onApply, onCancel }: {
  selected: string;
  defaultTheme?: string;
  onSelect: (id: string) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const cards = useMemo(() => visualThemes.map(theme => ({
    ...theme,
    thumbnail: htmlDocument(articleMarkup(specimen, { ...defaultLayout, theme: theme.id }, '阅读笔记'), specimen.title, true),
  })), []);

  return (
    <aside className="ww-theme-picker" aria-label="排版风格" id="ww-theme-picker">
      <header className="ww-theme-picker__head">
        <h3>排版风格</h3>
        <button type="button" className="ww-theme-picker__close" aria-label="取消试看" onClick={onCancel}>
          <Icon name="x" size={16} />
        </button>
      </header>
      <div className="ww-theme-picker__options">
        <div className="ww-theme-picker__cards">
          {cards.map(theme => (
            <button type="button" key={theme.id} className="ww-theme-picker__tile" aria-label={theme.name}
              aria-pressed={selected === theme.id} onClick={() => onSelect(theme.id)}>
              <span className="ww-theme-picker__mini" aria-hidden="true">
                <iframe title={theme.name + '缩略图'} sandbox="" tabIndex={-1} srcDoc={theme.thumbnail} />
              </span>
              <span className="ww-theme-picker__name">{theme.name}</span>
            </button>
          ))}
        </div>
        <details className="ww-theme-picker__base">
          <summary>基础样式</summary>
          <div>{baseThemes.map(theme => (
            <button type="button" key={theme.id} aria-pressed={selected === theme.id} onClick={() => onSelect(theme.id)}>
              {theme.name}
            </button>
          ))}</div>
        </details>
      </div>
      <footer className="ww-theme-picker__foot">
        <small>{defaultTheme ? '新稿默认使用' + themeName(defaultTheme) + '。' : ''}选择卡片可试看本篇效果。</small>
        <button type="button" className="ww-theme-picker__apply" onClick={onApply}>应用到本篇</button>
      </footer>
    </aside>
  );
}
