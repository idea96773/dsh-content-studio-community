import { useState, type FormEvent } from 'react';
import { templates, type ProfileView, type SectorProfile } from '../../shared/sector-profile';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton } from './ui';

export function SectorProfileForm({
  rpc,
  accountId,
  view,
  saved,
  onCancel,
}: {
  rpc: WewriteRpc;
  accountId: string;
  view: ProfileView;
  saved: (v: ProfileView) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<SectorProfile>(view.profile ?? templates.medical);
  const [version, reset] = useState(0);
  const [message, notify] = useState('');
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  function template(p: SectorProfile) {
    setDraft(p);
    reset((v) => v + 1);
    notify('');
    setIsError(false);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const val = (k: string) => String(form.get(k) ?? '');
    const words = (k: string) => [
      ...new Set(
        val(k)
          .split(/[，,\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    const profile = {
      name: val('name'),
      core: words('core'),
      longTail: words('longTail'),
      aliases: words('aliases'),
      exclude: words('exclude'),
      risk: words('risk'),
      source: val('source'),
      days: Number(val('days')),
      sort: val('sort'),
      budget: Number(val('budget')),
    };
    setBusy(true);
    setIsError(false);
    try {
      const next = await rpc.call<ProfileView>('sector/saveProfile', {
        account_id: accountId,
        profile,
        revision: view.revision,
      });
      saved(next);
      notify('账号配置已保存');
    } catch (e) {
      setIsError(true);
      notify(e instanceof Error ? e.message : '配置保存失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sd-profile-form">
      <div className="sd-tpl-bar">
        <span>载入示范模板：</span>
        <StudioButton onClick={() => template(templates.medical)}>阅读与出版</StudioButton>
        <StudioButton onClick={() => template(templates.ai)}>AI科技与智能体</StudioButton>
      </div>

      <form key={version} className="sd-profile-form" onSubmit={(e) => void submit(e)}>
        <label className="sd-field">
          <span>赛道名称</span>
          <input name="name" defaultValue={draft.name} required maxLength={80} />
        </label>

        <label className="sd-field">
          <span>核心关键词（必填）</span>
          <small>每行或逗号分隔，将作为快捷关注词显示在检索栏下方。</small>
          <textarea name="core" required defaultValue={draft.core.join('\n')} />
        </label>

        <label className="sd-field">
          <span>长尾需求词</span>
          <small>读者高频痛点词，用于扩展检索建议与结果命中高亮。</small>
          <textarea name="longTail" defaultValue={draft.longTail.join('\n')} />
        </label>

        <details className="sd-advanced">
          <summary>高级过滤词与默认预算（同义词 / 排除词 / 风险词 / 软预算）</summary>
          <div className="sd-advanced-body">
            <label className="sd-field">
              <span>同义词（每行或逗号分隔）</span>
              <textarea name="aliases" defaultValue={draft.aliases.join('\n')} />
            </label>
            <div className="sd-field-grid-2">
              <label className="sd-field">
                <span>排除词（命中的线索将过滤）</span>
                <textarea name="exclude" defaultValue={draft.exclude.join('\n')} />
              </label>
              <label className="sd-field">
                <span>风险标记词（命中的线索将醒目提示）</span>
                <textarea name="risk" defaultValue={draft.risk.join('\n')} />
              </label>
            </div>
            <div className="sd-field-grid-2">
              <label className="sd-field">
                <span>默认来源</span>
                <select name="source" defaultValue={draft.source}>
                  <option value="zhihu_search">知乎站内</option>
                  <option value="global_search">知乎全网</option>
                </select>
              </label>
              <label className="sd-field">
                <span>默认时间</span>
                <select name="days" defaultValue={draft.days}>
                  <option value="0">不限</option>
                  <option value="7">近7天</option>
                  <option value="30">近30天</option>
                </select>
              </label>
            </div>
            <div className="sd-field-grid-2">
              <label className="sd-field">
                <span>站内默认策略</span>
                <select name="sort" defaultValue={draft.sort}>
                  {Object.entries({
                    relevance: '相关性',
                    votes: '赞同',
                    comments: '评论',
                    edited: '编辑时间',
                    created: '创建时间',
                  }).map(([v, s]) => (
                    <option key={v} value={v}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sd-field">
                <span>每日软预算（次/天，0 为仅查看）</span>
                <input name="budget" type="number" min="0" max="100" required defaultValue={draft.budget} />
              </label>
            </div>
          </div>
        </details>

        <div className="cs-set-actions">
          <StudioButton primary type="submit" disabled={busy}>
            {busy ? '保存中…' : '保存账号配置'}
          </StudioButton>
          {onCancel && (
            <StudioButton onClick={onCancel} disabled={busy}>
              取消
            </StudioButton>
          )}
        </div>
      </form>

      {message && (
        <p role="status" className={isError ? 'cs-set-feedback-err' : 'cs-set-feedback-ok'}>
          {message}
        </p>
      )}
    </div>
  );
}
