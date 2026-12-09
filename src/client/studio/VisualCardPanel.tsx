import { useEffect, useRef, useState } from 'react';
import type { WewriteRpc } from '../lib/rpc';
import type { VisualArtRequest } from '@/shared/visual-art';
import { Icon } from '../components/Icon';
import { StudioButton } from './ui';
import { saveFile } from './VisualArticle';
import { VisualArtPanel, localImage } from './VisualArtPanel';
import {
  canvasBlob,
  cardBundle,
  cardLayouts,
  profiles,
  renderCard,
  type CardLayout,
  type CardStyle,
  type VisualCard,
} from './VisualCards';

export type CardSet = { cards: VisualCard[]; style: CardStyle };

export function VisualCardPanel({
  value,
  update,
  plans,
  excerpts,
  scope,
  rpc,
  verify,
  notify,
}: {
  value: CardSet;
  update(fn: (value: CardSet) => CardSet): void;
  plans: VisualCard[];
  excerpts: string[];
  scope: Pick<VisualArtRequest, 'account_id' | 'articleId' | 'sourceVersion'>;
  rpc: WewriteRpc;
  verify: () => Promise<void>;
  notify(message: string): void;
}) {
  const [selection, setSelection] = useState(0);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const canvasHost = useRef<HTMLDivElement>(null);

  const { cards, style } = value;
  const index = Math.min(selection, cards.length - 1);
  const card = cards[index];
  const original = card.planIndex === undefined ? undefined : plans[card.planIndex];

  function edit(patch: Partial<VisualCard>) {
    update((previous) => ({
      ...previous,
      cards: previous.cards.map((old, i) => ((card.id ? old.id === card.id : i === index) ? { ...old, ...patch } : old)),
    }));
  }

  function brand(patch: Partial<CardStyle>) {
    update((old) => ({ ...old, style: { ...old.style, ...patch } }));
  }

  function moveCard(delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= cards.length) return;
    update((old) => {
      const next = [...old.cards];
      [next[index], next[target]] = [next[target], next[index]];
      return { ...old, cards: next };
    });
    setSelection(target);
  }

  useEffect(() => {
    const container = canvasHost.current;
    let active = true;
    setReady(false);
    setError('');
    container?.replaceChildren();
    renderCard(card, style, index, cards.length)
      .then((canvas) => {
        if (!active || !container) return;
        canvas.setAttribute('aria-label', '第 ' + (index + 1) + ' 张，' + card.title);
        canvas.setAttribute('role', 'img');
        container.replaceChildren(canvas);
        setReady(true);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      active = false;
    };
  }, [card, style, index, cards.length]);

  async function output(bundle: boolean) {
    if (working) return;
    setWorking(true);
    try {
      await verify();
      const blob = bundle ? await cardBundle(cards, style) : await canvasBlob(await renderCard(card, style, index, cards.length));
      await verify();
      saveFile(
        blob,
        scope.articleId + '-' + scope.sourceVersion.slice(0, 8) + (bundle ? '-卡片.zip' : '-P' + String(index + 1).padStart(2, '0') + '.png'),
      );
      notify(bundle ? '已导出 ' + cards.length + ' 张卡片的 ZIP。' : '已导出当前卡片 PNG。');
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  async function upload(file: File, logo: boolean) {
    try {
      const url = await localImage(file);
      if (logo) brand({ logo: url });
      else edit({ image: url });
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  }

  function add() {
    if (cards.length >= 10) return;
    update((old) => {
      const used = new Set(old.cards.map((c) => c.planIndex));
      const next = plans.find((p) => !used.has(p.planIndex)) || { layout: 'statement' as const, title: '', body: '', source: '' };
      return { ...old, cards: [...old.cards, { ...next, id: crypto.randomUUID() }] };
    });
    setSelection(cards.length);
  }

  return (
    <div className="vs-grid vs-cards">
      <section className="vs-paper" aria-label="图文卡片内容编辑">
        <header className="vs-section">
          <h2>
            <Icon name="file-pen" size={16} />
            <span>卡片内容编排</span>
          </h2>
          <span className="vs-badge vs-badge--neutral">
            第 {index + 1} / {cards.length} 张（上限 10 张）
          </span>
        </header>

        <div className="vs-pager-bar">
          <nav className="vs-pager" aria-label="选择卡片">
            {cards.map((_, i) => (
              <button
                key={i}
                type="button"
                aria-label={'第 ' + (i + 1) + ' 张'}
                aria-pressed={index === i}
                onClick={() => setSelection(i)}
              >
                {String(i + 1).padStart(2, '0')}
              </button>
            ))}
            <button type="button" aria-label="增加卡片" title="增加卡片" disabled={cards.length >= 10} onClick={add}>
              <Icon name="plus" size={16} />
            </button>
          </nav>

          <div className="vs-card-ops">
            <StudioButton disabled={index === 0} onClick={() => moveCard(-1)} aria-label="前移当前卡片">
              前移
            </StudioButton>
            <StudioButton disabled={index === cards.length - 1} onClick={() => moveCard(1)} aria-label="后移当前卡片">
              后移
            </StudioButton>
          </div>
        </div>

        {plans.length > 10 && <p className="vs-help">母稿可拆为 {plans.length} 张，本套默认选取前 10 张，可逐张替换内容。</p>}

        <div className="vs-fields">
          <div className="vs-pair">
            <label>
              <span>页型</span>
              <select value={card.layout} onChange={(e) => edit({ layout: e.target.value as CardLayout })}>
                {Object.entries(cardLayouts).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </label>
            <label>
              <span>全套风格</span>
              <select
                value={style.profile}
                onChange={(e) => brand({ profile: e.target.value as CardStyle['profile'], accent: '' })}
              >
                {Object.entries(profiles).map(([id, p]) => (
                  <option key={id} value={id}>{p.label}</option>
                ))}
              </select>
            </label>
          </div>

          <label>
            <span>卡片标题</span>
            <input value={card.title} onChange={(e) => edit({ title: e.target.value })} />
          </label>
          <label>
            <span>正文</span>
            <textarea rows={5} value={card.body} onChange={(e) => edit({ body: e.target.value })} />
          </label>
          <label>
            <span>出处</span>
            <input
              value={card.source}
              placeholder="来源名称或可核对的文献标识"
              onChange={(e) => edit({ source: e.target.value })}
            />
          </label>

          <details>
            <summary>图片与构图{card.image ? '（已配图）' : ''}</summary>
            <div className="vs-fields">
              <label>
                <span>图片位置</span>
                <select
                  value={card.placement || 'illustration'}
                  onChange={(e) => edit({ placement: e.target.value as VisualCard['placement'] })}
                >
                  <option value="illustration">正文插图</option>
                  <option value="full">整图背景</option>
                </select>
              </label>
              <label>
                <span>上传本机图片</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void upload(file, false);
                  }}
                />
              </label>
              {card.image && (
                <button className="vs-link" type="button" onClick={() => edit({ image: undefined })}>
                  移除配图
                </button>
              )}
              <VisualArtPanel
                mode="inline"
                key={card.id || index}
                scope={scope}
                rpc={rpc}
                excerpts={excerpts}
                placement={card.placement || 'illustration'}
                apply={(url) => edit({ image: url })}
                notify={notify}
              />
            </div>
          </details>

          <details>
            <summary>账号品牌样式</summary>
            <div className="vs-fields">
              <div className="vs-pair">
                <label>
                  <span>账号署名</span>
                  <input value={style.brand} maxLength={60} onChange={(e) => brand({ brand: e.target.value })} />
                </label>
                <label>
                  <span>品牌色</span>
                  <input
                    type="color"
                    value={style.accent || profiles[style.profile].accent}
                    onChange={(e) => brand({ accent: e.target.value })}
                  />
                </label>
              </div>
              <label>
                <span>统一页脚</span>
                <input value={style.footer} maxLength={120} onChange={(e) => brand({ footer: e.target.value })} />
              </label>
              <label>
                <span>本机品牌标志</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void upload(file, true);
                  }}
                />
              </label>
              {style.logo && (
                <button type="button" className="vs-link" onClick={() => brand({ logo: undefined })}>
                  移除品牌标志
                </button>
              )}
            </div>
          </details>

          <div className="vs-actions" style={{ justifyContent: 'space-between' }}>
            <StudioButton
              disabled={!original}
              onClick={() => {
                if (original) edit({ ...original, id: card.id, image: card.image, placement: card.placement });
              }}
            >
              <Icon name="rotate-ccw" size={16} />
              <span>从母稿重排本张</span>
            </StudioButton>
            <StudioButton
              disabled={cards.length === 1}
              onClick={() => {
                update((old) => ({ ...old, cards: old.cards.filter((_, i) => i !== index) }));
                setSelection(Math.max(0, index - 1));
              }}
            >
              <Icon name="trash-2" size={16} />
              <span>移出本套</span>
            </StudioButton>
          </div>
        </div>
      </section>

      <section className="vs-paper vs-proof" aria-label="1080×1440 卡片画布预览与导出">
        <header className="vs-section">
          <h2>
            <Icon name="image" size={16} />
            <span>卡片画布预览</span>
          </h2>
          <span className="vs-badge vs-badge--ok">1080 × 1440 px</span>
        </header>
        <div className="vs-cardwell">
          {error && <p role="alert">{error}</p>}
          <div className="vs-canvas" ref={canvasHost} />
        </div>
        <footer className="vs-actions">
          <StudioButton disabled={working || !ready} onClick={() => void output(false)}>
            下载本张 PNG
          </StudioButton>
          <StudioButton primary disabled={working || !ready} onClick={() => void output(true)}>
            {working ? '导出中…' : `整套导出 ZIP（${cards.length} 张）`}
          </StudioButton>
        </footer>
      </section>
    </div>
  );
}
