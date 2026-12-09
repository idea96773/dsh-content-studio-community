import { voiceNames } from '@/shared/edition';
import { useMemo, useState } from 'react';
import type { TitleCandidate, TitleOutput } from '@/shared/title-lab';
import type { V3Selection } from '@/shared/v3-workflow';
import { Icon } from '../../components/Icon';
import { StudioButton } from '../ui';
import { personaLabel, type V3PersonaChoice, type V3PersonaConfig, type V3VoiceMode } from './api';

type ViewMode = 'top5' | 'all' | 'ab';

const RISK_LABEL: Record<TitleCandidate['riskLevel'], string> = {
  low: '低风险',
  medium: '中风险 · 需留心',
  high: '高风险 · 谨慎选用',
};

export function V3PersonaStrip({
  choice,
  onChange,
  accountDefault,
  savingDefault,
  onSaveDefault,
  disabled,
}: {
  choice: V3PersonaChoice;
  onChange: (next: V3PersonaChoice) => void;
  accountDefault: V3PersonaConfig | null;
  savingDefault: boolean;
  onSaveDefault: (voice: V3VoiceMode) => void;
  disabled?: boolean;
}) {
  const names = accountDefault?.methods?.voices ?? voiceNames;
  const defaultText = accountDefault ? personaLabel(accountDefault.persona,names) : '读取中…';
  const effectiveVoice: V3VoiceMode =
    choice === 'default' ? (accountDefault?.persona ?? 'none') : choice;

  return (
    <div className="v3-persona-strip" data-testid="v3-persona-strip">
      <div className="v3-persona-strip__head">
        <strong>作者人设（可选）</strong>
        <span className="v3-muted">
          默认不用人设。选择人设后，仅对正文写作生效。
        </span>
      </div>
      <div className="v3-persona-strip__controls">
        <div className="v3-segmented" role="radiogroup" aria-label="本次写作作者人设">
          {(
            [
              ['default', `随账号默认（${defaultText}）`],
              ['none', '不用人设'],
              ['shen-neutral', names[0]],
              ['laogu-patient', names[1]],
            ] as const
          ).filter(([,label])=>!!label).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={choice === value}
              disabled={disabled}
              data-testid={`v3-persona-${value}`}
              onClick={() => onChange(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {accountDefault && effectiveVoice !== accountDefault.persona && (
          <StudioButton
            disabled={disabled || savingDefault}
            onClick={() => onSaveDefault(effectiveVoice)}
          >
            {savingDefault ? '保存中…' : `将「${personaLabel(effectiveVoice,names)}」设为账号默认`}
          </StudioButton>
        )}
      </div>
    </div>
  );
}

export function V3TitleSelector({
  titles,
  selectedId,
  editedTitle,
  editedPromise,
  onPickCandidate,
  onChangeTitle,
  onChangePromise,
  personaChoice,
  onPersonaChange,
  accountDefault,
  savingDefault,
  onSaveDefault,
  writing,
  writtenArticleId,
  onStartWrite,
  writeButton,
  onOpenArticle,
}: {
  titles: TitleOutput;
  selectedId: string;
  editedTitle: string;
  editedPromise: string;
  onPickCandidate: (candidate: TitleCandidate) => void;
  onChangeTitle: (value: string) => void;
  onChangePromise: (value: string) => void;
  personaChoice: V3PersonaChoice;
  onPersonaChange: (next: V3PersonaChoice) => void;
  accountDefault: V3PersonaConfig | null;
  savingDefault: boolean;
  onSaveDefault: (voice: V3VoiceMode) => void;
  writing: boolean;
  writtenArticleId?: string;
  writeButton?: import('react').Ref<HTMLButtonElement>;
  onStartWrite: (selection: V3Selection) => void;
  onOpenArticle: (articleId: string) => void;
}) {
  const [view, setView] = useState<ViewMode>('top5');

  const byId = useMemo(
    () => new Map(titles.candidates.map((item, idx) => [item.id, { item, idx }])),
    [titles.candidates],
  );
  const top5 = useMemo(
    () =>
      titles.recommendations
        .map((rec) => {
          const hit = byId.get(rec.candidateId);
          return hit ? { rec, candidate: hit.item, ordinal: hit.idx + 1 } : null;
        })
        .filter((row): row is NonNullable<typeof row> => row !== null),
    [titles.recommendations, byId],
  );

  const selectedCandidate = byId.get(selectedId)?.item;
  const isModified =
    !selectedCandidate ||
    editedTitle.trim() !== selectedCandidate.text.trim() ||
    editedPromise.trim() !== selectedCandidate.promise.trim();

  function triggerWrite() {
    const cleanTitle = editedTitle.trim();
    const cleanPromise = editedPromise.trim();
    if (!cleanTitle) return;
    if (!isModified && selectedCandidate && !selectedCandidate.eliminated) {
      onStartWrite({ kind: 'candidate', candidateId: selectedCandidate.id });
    } else {
      onStartWrite({
        kind: 'custom',
        title: cleanTitle,
        ...(cleanPromise ? { promise: cleanPromise } : {}),
      });
    }
  }

  return (
    <section className="v3-card" aria-label="标题候选与直接写作" data-testid="v3-title-selector">
      <header className="v3-card__head">
        <div>
          <h2>选择标题并直接写作</h2>
          <p className="v3-muted">
            已按当前写作方法产出 {titles.candidates.length} 个候选、Top {top5.length} 推荐与 {titles.ab.length} 组单变量 A/B 建议。选定后直接成稿，无需额外审批关卡或中转页。
          </p>
        </div>
        <div className="v3-segmented" role="tablist" aria-label="标题视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'top5'}
            data-testid="v3-titles-tab-top5"
            onClick={() => setView('top5')}
          >
            Top 5 推荐
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'all'}
            data-testid="v3-titles-tab-all"
            onClick={() => setView('all')}
          >
            全部 {titles.candidates.length} 个候选
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'ab'}
            data-testid="v3-titles-tab-ab"
            onClick={() => setView('ab')}
          >
            {titles.ab.length} 组 A/B 建议
          </button>
        </div>
      </header>

      {titles.brief.length > 0 && (
        <details className="v3-fold">
          <summary>查看爆点简报（{titles.brief.length} 条）</summary>
          <ul className="v3-brief-list">
            {titles.brief.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </details>
      )}

      <div className="v3-title-split">
        <div className="v3-title-split__main">
          {view === 'top5' && (
            <div className="v3-title-grid v3-title-grid--single" data-testid="v3-titles-top5">
              {top5.map(({ rec, candidate, ordinal }) => {
                const active = selectedId === candidate.id;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className={active ? 'v3-title-card v3-title-card--active' : 'v3-title-card'}
                    aria-pressed={active}
                    data-testid={`v3-title-candidate-${candidate.id}`}
                    onClick={() => onPickCandidate(candidate)}
                  >
                    <div className="v3-title-card__top">
                      <span className="v3-pill v3-pill--brand">{rec.role}</span>
                      <span className="v3-pill">
                        #{String(ordinal).padStart(2, '0')} · {candidate.primaryMethod}
                      </span>
                      <strong className="v3-score">{candidate.finalScore} 分</strong>
                    </div>
                    <div className="v3-title-card__text">{candidate.text}</div>
                    <p className="v3-title-card__reason">{rec.reason}</p>
                    <div className="v3-title-card__foot">
                      <span>核心承诺：{candidate.promise}</span>
                      <span className={`v3-risk v3-risk--${candidate.riskLevel}`}>
                        {RISK_LABEL[candidate.riskLevel]}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {view === 'all' && (
            <div className="v3-title-list" data-testid="v3-titles-all">
              {titles.candidates.map((candidate, idx) => {
                const active = selectedId === candidate.id;
                const role = titles.recommendations.find((r) => r.candidateId === candidate.id)?.role;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className={active ? 'v3-title-row v3-title-row--active' : 'v3-title-row'}
                    aria-pressed={active}
                    disabled={candidate.eliminated}
                    data-testid={`v3-title-all-${candidate.id}`}
                    onClick={() => onPickCandidate(candidate)}
                  >
                    <span className="v3-ordinal">#{String(idx + 1).padStart(2, '0')}</span>
                    <div className="v3-title-row__main">
                      <div className="v3-title-row__headline">
                        <strong>{candidate.text}</strong>
                        {role && <span className="v3-pill v3-pill--brand">{role}</span>}
                        {candidate.eliminated && <span className="v3-pill v3-pill--warn">已淘汰</span>}
                      </div>
                      <div className="v3-title-row__meta">
                        <span>主方法：{candidate.primaryMethod}</span>
                        <span>钩子：{candidate.hook}</span>
                        <span>承诺：{candidate.promise}</span>
                        <span className={`v3-risk v3-risk--${candidate.riskLevel}`}>
                          {RISK_LABEL[candidate.riskLevel]}
                        </span>
                      </div>
                    </div>
                    <strong className="v3-score">{candidate.finalScore}</strong>
                  </button>
                );
              })}
            </div>
          )}

          {view === 'ab' && (
            <div className="v3-ab-list" data-testid="v3-titles-ab">
              {titles.ab.map((pair, idx) => {
                const a = byId.get(pair.a)?.item;
                const b = byId.get(pair.b)?.item;
                if (!a || !b) return null;
                return (
                  <div key={`${pair.a}-${pair.b}`} className="v3-ab-card">
                    <div className="v3-ab-card__head">
                      <strong>
                        A/B 对照组 {idx + 1} · 单变量：{pair.variable}
                      </strong>
                      <span className="v3-muted">保持一致：{pair.constants}</span>
                    </div>
                    <p className="v3-muted">试验假设：{pair.hypothesis}</p>
                    <div className="v3-ab-card__pair">
                      <button
                        type="button"
                        className={selectedId === a.id ? 'v3-ab-option v3-ab-option--active' : 'v3-ab-option'}
                        onClick={() => onPickCandidate(a)}
                      >
                        <span className="v3-pill">版本 A · {a.finalScore} 分</span>
                        <strong>{a.text}</strong>
                      </button>
                      <button
                        type="button"
                        className={selectedId === b.id ? 'v3-ab-option v3-ab-option--active' : 'v3-ab-option'}
                        onClick={() => onPickCandidate(b)}
                      >
                        <span className="v3-pill">版本 B · {b.finalScore} 分</span>
                        <strong>{b.text}</strong>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* P02 右侧 304px 标题研究 6 维解析面板 */}
        {selectedCandidate && (
          <aside className="v3-title-inspector" aria-label="标题研究六维解析">
            <div className="v3-inspector-head">
              <div>
                <span className="v3-inspector-kicker">标题研究解析</span>
                <h3>综合得分 {selectedCandidate.finalScore} / 100</h3>
              </div>
              <span className={`v3-risk v3-risk--${selectedCandidate.riskLevel}`}>
                {RISK_LABEL[selectedCandidate.riskLevel]}
              </span>
            </div>

            <div className="v3-inspector-meta">
              <div>
                <span>主方法</span>
                <strong>{selectedCandidate.primaryMethod}</strong>
              </div>
              <div>
                <span>情绪/好奇钩子</span>
                <strong>{selectedCandidate.hook}</strong>
              </div>
            </div>

            <div className="v3-rubric-list">
              {Object.entries(selectedCandidate.scores).map(([dim, val]) => {
                const pct = Math.max(0, Math.min(100, Number(val) <= 20 ? Number(val) * 5 : Number(val)));
                return (
                  <div key={dim} className="v3-rubric-row">
                    <div className="v3-rubric-row__head">
                      <span>{dim}</span>
                      <strong>{val}</strong>
                    </div>
                    <div className="v3-rubric-bar" aria-hidden="true">
                      <span style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedCandidate.deductions.length > 0 && (
              <div className="v3-inspector-deduct">
                <strong>扣分与风控明细</strong>
                <ul>
                  {selectedCandidate.deductions.map((d, i) => (
                    <li key={i}>
                      <span>{d.reason}</span>
                      <strong>-{d.points}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {selectedCandidate.risk && (
              <p className="v3-inspector-note">合规提醒：{selectedCandidate.risk}</p>
            )}
          </aside>
        )}
      </div>

      <div className="v3-write-bar" data-testid="v3-write-confirm-bar">
        <div className="v3-write-bar__fields">
          <label className="v3-field">
            <span>
              最终成稿标题
              {isModified && <em className="v3-tag-inline">已手改 · 将以自拟标题提交</em>}
            </span>
            <input
              type="text"
              maxLength={300}
              disabled={writing}
              data-testid="v3-selected-title-input"
              value={editedTitle}
              onChange={(e) => onChangeTitle(e.target.value)}
              placeholder="选择上方候选或直接修改标题"
            />
          </label>
          <label className="v3-field">
            <span>核心承诺（将随标题送入正文写作，确保正文兑现）</span>
            <input
              type="text"
              maxLength={3000}
              disabled={writing}
              data-testid="v3-selected-promise-input"
              value={editedPromise}
              onChange={(e) => onChangePromise(e.target.value)}
              placeholder="可选：一句话写明正文必须回答的问题或核心结论"
            />
          </label>
        </div>

        <V3PersonaStrip
          choice={personaChoice}
          onChange={onPersonaChange}
          accountDefault={accountDefault}
          savingDefault={savingDefault}
          onSaveDefault={onSaveDefault}
          disabled={writing}
        />

        <div className="v3-write-bar__actions">
          {writtenArticleId ? (
            <StudioButton primary onClick={() => onOpenArticle(writtenArticleId)}>
              打开已生成的文章进行精修
            </StudioButton>
          ) : (
            <button
              type="button"
              className="cs-button cs-primary v3-cta-lg"
              ref={writeButton}
              data-testid="v3-write-from-title"
              disabled={writing || !editedTitle.trim()}
              onClick={triggerWrite}
            >
              <Icon name={writing ? 'loader-circle' : 'pen-line'} size={16} className={writing ? 'ww-spin' : undefined} />
              <span>{writing ? '正在直接成稿（约 1600 字）…' : '选定标题 · 直接开始写作'}</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
