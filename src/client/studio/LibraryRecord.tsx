import { useId, useEffect, useRef, useState } from 'react';
import { FeishuSync } from './FeishuSync';
import { LibraryAttachment } from './LibraryAttachment';
import { LibraryMarkdown } from './LibraryMarkdown';
import { normalizeFeishuUrl, type LibraryDetail, type LibraryItem, type LibraryRights } from '@/shared/library';
import { useStore } from '../store';
import { Icon } from '../components/Icon';
import { categories, dateText, errorText, formatOf, permissionKeys, permissionLabels, type LibraryScope } from './library-display';
import { StudioButton, StudioModal } from './ui';

function SourceLink({ value }: { value: string }) {
  try {
    const url = normalizeFeishuUrl(value);
    return <a href={url} target="_blank" rel="noopener noreferrer">{url} <Icon name="external-link" size={12}/></a>;
  } catch { return <span>{value}</span>; }
}

function RightsEditor({ detail, rpc, accountId, close, saved }: LibraryScope & {
  detail: LibraryDetail; close(): void; saved(detail: LibraryDetail): void;
}) {
  const formId = useId();
  const [base, setBase] = useState(detail);
  const [rights, setRights] = useState<LibraryRights>(detail.rights);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  async function perform(refresh: boolean) {
    if (active.current) return;
    const operation = new AbortController();
    active.current = operation; setBusy(true); setError(''); setNotice('');
    try {
      const scope = { account_id: accountId, id: detail.id };
      const next = refresh ? await rpc.call<LibraryDetail>('library/read', scope, operation.signal) :
        await rpc.call<LibraryDetail>('library/rights', { ...scope, revision: base.revision, rights }, operation.signal);
      if (operation.signal.aborted) return;
      if (refresh) { setBase(next); setRights(next.rights); setNotice('已读取最新授权，请核对后保存。'); }
      else saved(next);
    } catch (e) { if (!operation.signal.aborted) setError(errorText(e)); }
    finally { active.current = null; if (!operation.signal.aborted) setBusy(false); }
  }
  return <StudioModal open title="调整使用权限" className="lb-dialog" closeLabel="关闭" onClose={() => { if (!active.current) close(); }}
    footer={<>
      <StudioButton disabled={busy} onClick={close}>取消</StudioButton>
      <StudioButton primary type="submit" form={formId} disabled={busy || permissionKeys.every(key => rights[key] === base.rights[key])}>
        {busy ? '正在处理…' : '保存权限'}</StudioButton>
    </>}
  >
    <form id={formId} className="lb-form" onSubmit={e => { e.preventDefault(); void perform(false); }}>
      <p>{detail.title} · 请按持有人的授权逐项登记。</p>
      {permissionKeys.map(key => <label key={key} className="lb-choice">{permissionLabels[key]}
        <input type="checkbox" checked={rights[key]} disabled={busy}
          onChange={e => setRights({ ...rights, [key]: e.target.checked })}/></label>)}
      {error && <div role="alert" className="lb-alert">{error} <StudioButton disabled={busy}
        onClick={() => void perform(true)}>重新读取权限</StudioButton></div>}
      {notice && <div role="status" className="lb-notice">{notice}</div>}
    </form>
  </StudioModal>;
}

export function LibraryRecord({ rpc, accountId, item, saved, isPicked, onTogglePick, onOpenPeer }: LibraryScope & {
  item: LibraryItem;
  saved(detail: LibraryDetail, notice?: string): void;
  isPicked?: boolean;
  onTogglePick?(version: number): void;
  onOpenPeer?(id: string): void;
}) {
  const { navigate, refreshSnapshot } = useStore();
  const opening = useRef<AbortController>();
  const [openingVersion, setOpeningVersion] = useState(false);
  useEffect(() => () => opening.current?.abort(), [rpc, accountId, item.id, item.revision]);
  const [version, setVersion] = useState<number>();
  const [detail, setDetail] = useState<LibraryDetail | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [mdExpanded, setMdExpanded] = useState(false);
  useEffect(() => {
    const operation = new AbortController();
    setError(''); setDetail(null); setMdExpanded(false);
    void rpc.call<LibraryDetail>('library/read', {
      account_id: accountId, id: item.id, ...(version === undefined ? {} : { version }),
    }, operation.signal).then(data => { if (!operation.signal.aborted) setDetail(data); })
      .catch(e => { if (!operation.signal.aborted) setError(errorText(e)); });
    return () => operation.abort();
  }, [accountId, rpc, item.id, version, attempt]);
  if (error) return <div role="alert" className="lb-alert">{error} <StudioButton onClick={() => setAttempt(i => i + 1)}>重新读取详情</StudioButton></div>;
  if (!detail) return <p role="status" className="lb-empty">正在读取资料详情…</p>;
  const linked = detail.kind === 'feishu';
  const pendingLink = linked && !detail.latestVersion;
  const historical = !pendingLink && detail.version !== detail.latestVersion;
  const snapshot = detail.versions.find(v => v.version === detail.version);
  const primarySource = (historical && snapshot ? snapshot.sourceName : detail.sources[0]?.name) ?? '本地目录';
  const sourceFormat = formatOf(detail, snapshot?.relativePath) + (detail.assets.length ? ' · ' + detail.assets.length + ' 图' : '');
  const rights = detail.rights;
  const summary = pendingLink ? '链接尚未读取' : permissionKeys.some(key => key !== 'local' && rights[key])
    ? '已指定用途' : rights.local ? '仅本机' : '均未授权';
  const sources = historical && snapshot ? [{ name: snapshot.sourceName, path: snapshot.relativePath }] : detail.sources;
  const canPick = Boolean(detail.latestVersion && onTogglePick);

  return (
    <div className="lb-record">
      <div className="lb-detail-head">
        <div className="lb-detail-top">
          <div className="lb-detail-badges">
            <span className="lb-cat-badge">{categories[detail.category]}</span>
            <span className="lb-meta-chip">{detail.metadata?.publisher ?? primarySource}</span>
            <span className="lb-meta-chip">{sourceFormat}</span>
            <span className="lb-tag">
              {pendingLink ? '已登记 · 待读取' : 'v' + detail.version + (historical ? ' · 历史版本' : ' · 本地资料')}
            </span>
          </div>
          <div className="lb-detail-actions">
            {canPick && (
              <StudioButton
                disabled={historical || !rights.local}
                title={historical ? '请选择当前版本作为写作参考' : undefined}
                className={isPicked ? 'lb-picked-btn' : undefined}
                onClick={() => onTogglePick?.(detail.version)}
              >
                {isPicked ? '已选入工作台' : '选作写作参考'}
              </StudioButton>
            )}
            {rights.local && detail.text.trim() && (
              <StudioButton
                disabled={openingVersion}
                onClick={async () => {
                  if (opening.current) return;
                  const request = new AbortController(); opening.current = request; setOpeningVersion(true);
                  try {
                    const article = await rpc.call<{ id: string }>('library/openArticle', { account_id: accountId, id: detail.id, version: detail.version }, request.signal);
                    await refreshSnapshot();
                    if (!request.signal.aborted) navigate({ kind: 'article', id: article.id });
                  } catch (e) { if (!request.signal.aborted) setError(errorText(e)); }
                  finally { opening.current = undefined; if (!request.signal.aborted) setOpeningVersion(false); }
                }}
              >
                在编辑器中打开
              </StudioButton>
            )}
          </div>
        </div>
        <h2>{detail.title}</h2>
        <div className="lb-meta">更新于 {dateText(snapshot?.createdAt ?? detail.updatedAt)}</div>
      </div>

      <div className="lb-detail-body">
        {linked && !historical && (
          <div className="lb-feishu-card">
            <FeishuSync {...{ rpc, accountId, detail }} saved={next => { setDetail(next); saved(next, '已读取飞书正文，请在版本记录中核对。'); }} />
          </div>
        )}

        {!!detail.assets.length && (
          <section className="lb-assets-card" aria-label="配套本地图片">
            <div className="lb-assets-head">
              <strong><Icon name="image" size={16} /> 配套本地图片（{detail.assets.length} 张）</strong>
              <small>已关联本地图片附件清单</small>
            </div>
            <div className="lb-assets-grid">
              {detail.assets.map(asset => <LibraryAttachment key={detail.version + '/' + asset.relativePath}
                {...{ asset, rpc, accountId }} id={detail.id} version={detail.version} />)}
            </div>
          </section>
        )}

        {pendingLink ? (
          <p className="lb-excerpt">已登记来源入口，正文待读取。</p>
        ) : !rights.local ? (
          <p className="lb-excerpt">本机使用未授权，可在使用权限中调整。</p>
        ) : detail.text.trim() ? (
          <LibraryMarkdown text={detail.text} expanded={mdExpanded} onExpand={() => setMdExpanded(true)} />
        ) : (
          <p className="lb-excerpt">这份资料没有正文摘录。</p>
        )}

        {detail.category === 'peer' && (
          <div className="lb-peer-banner">
            <div>
              <strong><Icon name="file-text" size={16} /> 同行研究提示</strong>
              <p className="lb-rule">同行资料用于角度研究，医学事实需另行核对出处。</p>
            </div>
            {onOpenPeer && (
              <StudioButton onClick={() => onOpenPeer(detail.id)}>查看/编辑同行拆解</StudioButton>
            )}
          </div>
        )}

        {!!detail.warnings.length && (
          <ul className="lb-warnings">{detail.warnings.map((s, i) => <li key={i}>{s}</li>)}</ul>
        )}

        <section className="lb-gov" aria-label="使用权限">
          <header className="lb-gov-head">
            <div className="lb-gov-summary">
              <Icon name="shield" size={16} />
              <strong>来源、版本与使用权限</strong>
              <small>{historical ? '最新 v' + detail.latestVersion + ' · ' : ''}v{detail.version} · {summary}</small>
            </div>
            {!pendingLink && !historical && (
              <StudioButton onClick={() => setEditing(true)}><Icon name="settings" size={12}/>调整权限</StudioButton>
            )}
          </header>

          <details className="lb-fold-block" open={pendingLink || undefined}>
            <summary>来源记录与授权明细</summary>
            <div className="lb-fold-content">
              {!linked && <dl className="lb-facts">
                <dt>原文章标题</dt><dd>{detail.metadata?.originalTitle ?? '未知'}</dd>
                <dt>公众号名称</dt><dd>{detail.metadata?.publisher ?? '未知'}</dd>
                <dt>原始发布时间</dt><dd>{detail.metadata?.publishedAt ?? '未知'}</dd>
                <dt>下载时间</dt><dd>{detail.metadata?.downloadedAt ?? '未知'}</dd>
                <dt>原文链接</dt><dd>{detail.metadata?.originalUrl
                  ? <a href={detail.metadata.originalUrl} target="_blank" rel="noreferrer">{detail.metadata.originalUrl}</a> : '未知'}</dd>
              </dl>}
              {sources.map((s, index) => (
                <dl key={index} className="lb-facts">
                  <dt>来源</dt><dd>{s.name}</dd>
                  <dt>{linked ? '链接' : '文件'}</dt><dd>{linked ? <SourceLink value={s.path}/> : s.path}</dd>
                </dl>
              ))}
              <div className="lb-perm-grid">
                {permissionKeys.map(key => (
                  <div className="lb-perm-row" key={key}>
                    <span>{permissionLabels[key]}</span>
                    <span className="lb-tag" data-enabled={rights[key]}>{rights[key] ? '允许' : '未授权'}</span>
                  </div>
                ))}
              </div>
            </div>
          </details>

          <details open={historical || undefined} className="lb-history">
            <summary>版本记录</summary>
            {pendingLink ? <p>{dateText(detail.updatedAt)} · 登记来源入口</p> : (
              <ul>
                {[...detail.versions].reverse().map(v => (
                  <li key={v.version}>
                    <b>v{v.version}</b> · {dateText(v.createdAt)}
                    <small>{v.sourceName} · {v.relativePath}</small>
                    {detail.version === v.version ? <span>正在查看</span> : (
                      <button type="button" aria-label={'查看版本 v' + v.version}
                        onClick={() => setVersion(v.version === detail.latestVersion ? undefined : v.version)}>查看版本</button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </details>

          {detail.audit.length > 0 && (
            <details className="lb-history">
              <summary>授权变更记录</summary>
              <ul>
                {[...detail.audit].reverse().map((a, i) => (
                  <li key={i}>
                    <b>v{a.version} · {dateText(a.at)}</b>
                    <small>{a.reason === 'version' ? '内容更新，重新核对外部用途' : a.reason === 'source' ? '新增来源，重新核对外部用途' : '编辑调整权限'}</small>
                    <small>{permissionKeys.filter(k => a.before[k] !== a.after[k]).map(k => permissionLabels[k] + (a.after[k] ? ' · 允许' : ' · 撤销')).join('，')}</small>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </div>

      {editing && (
        <RightsEditor {...{ rpc, accountId, detail }}
          close={() => { setEditing(false); setAttempt(n => n + 1); }}
          saved={next => { setEditing(false); setDetail(next); saved(next); }}
        />
      )}
    </div>
  );
}
