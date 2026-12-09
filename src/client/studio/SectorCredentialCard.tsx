import { useEffect, useRef, useState } from 'react';
import type { WewriteRpc } from '../lib/rpc';
import type { Quotas, Pool } from '../../shared/sector-discovery';
import { StudioButton } from './ui';
import './sector-discovery.css';

const POOL_LABELS: Record<Pool, string> = {
  zhihu_search: '知乎站内搜索',
  global_search: '知乎全网搜索',
  question_discovery: '同题回答研究',
};

export function SectorCredentialCard({ rpc, accountId }: { rpc: WewriteRpc; accountId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [isError, setIsError] = useState(false);
  const [quota, setQuota] = useState<{
    quotas: Quotas;
    pending: Pool | null;
    spent: number;
    contended: boolean;
  } | null>(null);

  useEffect(() => {
    let active = true;
    rpc
      .call<{ configured: boolean }>('sector/status', { account_id: accountId })
      .then((v) => {
        if (active) setConfigured(v.configured);
      })
      .catch(() => {
        if (active) {
          setIsError(true);
          setMessage('凭据状态读取失败');
        }
      });
    return () => {
      active = false;
    };
  }, [rpc, accountId]);

  async function act(save: boolean) {
    setBusy(true);
    setMessage('');
    setIsError(false);
    try {
      if (save) {
        const secret = input.current?.value.trim() ?? '';
        if (input.current) input.current.value = '';
        if (!/^[!-~]{8,512}$/.test(secret)) throw Error('请重新复制完整 Access Secret，去除首尾空白');
        const status = await rpc.call<{ configured: boolean }>('sector/key', {
          account_id: accountId,
          secret,
        });
        setConfigured(status.configured);
        setQuota(null);
        setMessage('密钥已保存至宿主凭据库');
      } else {
        setQuota(await rpc.call('sector/quota', { account_id: accountId }));
      }
    } catch (e) {
      setIsError(true);
      setMessage(
        save ? ([
          '请重新复制完整 Access Secret，去除首尾空白', '上次调用尚待额度对账，暂不能更换密钥',
          '找不到当前 Harness 的凭据目录，请从已初始化的 Profile 打开工作台',
          '本平台尚不支持 Windows 本机凭据库，请使用宿主环境凭据', '宿主来源只读或历史引用仍在使用',
        ].find(hint => e instanceof Error && e.message.includes(hint)) ?? '知乎密钥未保存，请检查本机凭据库是否可用或正在被占用')
          : e instanceof Error ? e.message : '额度查询失败',
      );
    } finally {
      setBusy(false);
    }
  }

  const badgeClass =
    configured === null
      ? 'cs-set-badge cs-set-badge--neutral'
      : configured
        ? 'cs-set-badge cs-set-badge--ok'
        : 'cs-set-badge cs-set-badge--warn';
  const badgeText =
    configured === null ? '状态未知' : configured ? '已配置' : '未配置';

  return (
    <section
      className="cs-set-card"
      aria-label="知乎开放平台"
      data-testid="sector-credential-card"
    >
      <div className="cs-set-card-head">
        <h2>知乎开放平台</h2>
        <span className={badgeClass}>共享凭据 · {badgeText}</span>
      </div>
      <p className="cs-set-feedback-note">
        用于「选题中心 → 赛道发现」主动检索与只读免费额度核对。免费次数以个人中心或额度查询结果为准。密钥仅写入宿主安全凭据库，页面不读取、不回显、不保存明文。
      </p>
      <div className="cs-set-form">
        <label className="cs-set-field">
          <span>写入或替换 Access Secret</span>
          <input
            type="password"
            autoComplete="new-password"
            placeholder="输入知乎开放平台 Access Secret，提交后自动清空"
            ref={input}
            disabled={busy}
          />
        </label>
        <div className="cs-set-actions">
          <a href="https://developer.zhihu.com/profile" target="_blank" rel="noopener noreferrer">申请 Access Secret（个人中心）</a>
          <StudioButton primary disabled={busy} onClick={() => void act(true)}>
            保存密钥
          </StudioButton>
          <StudioButton disabled={busy || !configured} onClick={() => void act(false)}>
            查询免费额度
          </StudioButton>
        </div>
      </div>

      {quota && (
        <div style={{ display: 'grid', gap: '10px' }}>
          <div className="cs-set-quota-grid">
            {(Object.keys(POOL_LABELS) as Pool[]).map((k) => {
              const v = quota.quotas[k];
              return (
                <div className="cs-set-quota-item" key={k}>
                  <span>{POOL_LABELS[k]}</span>
                  <strong>{v ? `${v.remaining} / ${v.total}` : '未知'}</strong>
                  <small>{v ? `已用 ${v.used} 次` : '暂未返回额度明细'}</small>
                </div>
              );
            })}
          </div>
          <div
            className={
              quota.contended
                ? 'sd-callout sd-callout--err'
                : quota.pending
                  ? 'sd-callout sd-callout--warn'
                  : 'sd-callout sd-callout--ok'
            }
          >
            <span>
              本业务账号今日已预留 <strong>{quota.spent}</strong> 次 ·{' '}
              {quota.contended
                ? '共享计数异常，今日停止业务调用'
                : quota.pending
                  ? '等待共享额度对账'
                  : '已对账'}
            </span>
          </div>
        </div>
      )}

      {message && (
        <p
          role="status"
          className={isError ? 'cs-set-feedback-err' : 'cs-set-feedback-ok'}
        >
          {message}
        </p>
      )}
    </section>
  );
}
