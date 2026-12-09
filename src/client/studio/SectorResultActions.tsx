import { useState } from 'react';
import type { SectorItem } from '../../shared/sector-results';
import type { LinkReview } from '../../shared/sector-research';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton, StudioModal } from './ui';

export function SectorResultActions({
  rpc,
  accountId,
  row,
  remove,
  onTopicCreated,
  onAddedChange,
}: {
  rpc: WewriteRpc;
  accountId: string;
  row: SectorItem;
  remove: () => void;
  onTopicCreated?: (id: string, title: string) => void;
  onAddedChange?: (added: boolean) => void;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [read, setRead] = useState(false);
  const [worth, setWorth] = useState(false);
  const [rights, setRights] = useState(false);
  const [medical, setMedical] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [isError, setIsError] = useState(false);
  const [link, setLink] = useState<LinkReview | null>(null);

  async function check() {
    setBusy(true);
    setLink(null);
    setFeedback('');
    setIsError(false);
    try {
      setLink(await rpc.call('sector/checkLink', { account_id: accountId, id: row.id }));
    } catch (e) {
      setIsError(true);
      setFeedback(e instanceof Error ? e.message : '原文检查失败');
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    setBusy(true);
    setFeedback('');
    setIsError(false);
    try {
      const v = await rpc.call<{ existing: boolean; id: string }>('sector/addTopic', {
        account_id: accountId,
        id: row.id,
        title,
        read,
        worth,
        citationAuthorized: rights,
        medical,
      });
      if (!v.existing) onTopicCreated?.(v.id, title);
      setAdded(true);
      onAddedChange?.(true);
      setFeedback(v.existing ? '此来源已在本账号选题池' : '已加入本账号候选选题池');
      setDrawerOpen(false);
    } catch (e) {
      setIsError(true);
      setFeedback(e instanceof Error ? e.message : '入池失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {link && (
        <div className="sd-link-result" role="status">
          <span>外链安全校验：{link.status}</span>
          {link.url && (
            <a href={link.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
              在浏览器打开原文
            </a>
          )}
        </div>
      )}

      <div className="sd-clue-footer">
        <div className="sd-clue-hits">
          <span>
            命中词：<strong>{row.hits.join('、') || '—'}</strong>
          </span>
          <span className={read ? 'sd-badge sd-badge--ok' : 'sd-badge sd-badge--neutral'}>
            {read ? '已核读' : '待核读'}
          </span>
          {added && <span className="sd-badge sd-badge--ok">已入池</span>}
        </div>
        <div className="sd-clue-ops">
          <StudioButton disabled={busy} onClick={() => void check()}>
            检查原文地址
          </StudioButton>
          <StudioButton
            primary={!added}
            disabled={added}
            onClick={() => setDrawerOpen(true)}
          >
            {added ? '已加入选题池' : '加入选题池'}
          </StudioButton>
          <StudioButton onClick={remove}>移除本次线索</StudioButton>
        </div>
      </div>

      {feedback && !drawerOpen && (
        <p role="status" className={isError ? 'cs-set-feedback-err' : 'cs-set-feedback-ok'}>
          {feedback}
        </p>
      )}

      <StudioModal
        open={drawerOpen}
        className="sd-modal"
        title="加入当前账号选题池"
        closeLabel="关闭入池窗口"
        onClose={() => setDrawerOpen(false)}
        footer={
          <>
            <StudioButton onClick={() => setDrawerOpen(false)} disabled={busy}>
              取消
            </StudioButton>
            <StudioButton
              primary
              disabled={busy || !worth || !rights || !title.trim() || added}
              onClick={() => void add()}
            >
              {busy ? '提交中…' : '确认加入选题池'}
            </StudioButton>
          </>
        }
      >
        <div className="sd-profile-form">
          <div className="sd-ref-box">
            <span>参考线索（仅留存来源链接，不保存外部标题与正文）</span>
            <strong>{row.title}</strong>
            <span className="sd-ref-url">{row.url}</span>
          </div>

          <label className="sd-field">
            <span>自拟选题名称（必填）</span>
            <small>请结合本账号定位拟定自己的选题名称，避免直接照搬外部标题。</small>
            <input
              value={title}
              maxLength={160}
              placeholder="输入您自拟的公众号选题名称"
              disabled={added || busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>

          <fieldset className="sd-fieldset" disabled={added || busy}>
            <label className="sd-check-card">
              <input
                type="checkbox"
                checked={read}
                onChange={(e) => setRead(e.target.checked)}
              />
              <div>
                <strong>我已核读正文</strong>
                <small>点击打开原文不会自动勾选；未核读也可先以「待核读」状态入池后续补核。</small>
              </div>
            </label>

            <label className="sd-check-card">
              <input
                type="checkbox"
                checked={worth}
                onChange={(e) => setWorth(e.target.checked)}
              />
              <div>
                <strong>值得继续研究（入池必选）</strong>
                <small>确认该线索与本账号读者需求匹配，值得进入候选选题池。</small>
              </div>
            </label>

            <label className="sd-check-card">
              <input
                type="checkbox"
                checked={medical}
                onChange={(e) => setMedical(e.target.checked)}
              />
              <div>
                <strong>需要医学内容审核</strong>
                <small>仅用于标记医学审核清单；服务端既有的医学审核门禁不会因取消勾选而被绕过。</small>
              </div>
            </label>

            <label className="sd-check-card">
              <input
                type="checkbox"
                checked={rights}
                onChange={(e) => setRights(e.target.checked)}
              />
              <div>
                <strong>已确认允许在本地保存此来源链接、自拟题名及研究状态（入池必选）</strong>
                <small>遵循数据留存边界，不保存外部摘要与正文内容。</small>
              </div>
            </label>
          </fieldset>

          {feedback && (
            <p role="status" className={isError ? 'cs-set-feedback-err' : 'cs-set-feedback-ok'}>
              {feedback}
            </p>
          )}
        </div>
      </StudioModal>
    </>
  );
}
