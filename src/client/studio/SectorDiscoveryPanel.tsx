import { useEffect, useState } from 'react';
import type { ProfileView } from '../../shared/sector-profile';
import type { WewriteRpc } from '../lib/rpc';
import { SectorSearch } from './SectorSearch';
import { SectorProfileForm } from './SectorProfileForm';
import { StudioButton, StudioModal } from './ui';
import './sector-discovery.css';

export function SectorDiscoveryPanel({
  rpc,
  accountId,
  onTopicCreated,
  onOpenSettings,
}: {
  rpc: WewriteRpc;
  accountId: string;
  onTopicCreated?: (id: string, title: string) => void;
  onOpenSettings?: () => void;
}) {
  const [view, setView] = useState<ProfileView | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);

  useEffect(() => {
    let active = true;
    rpc
      .call<ProfileView>('sector/profile', { account_id: accountId })
      .then((v) => {
        if (active) setView(v);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : '读取配置失败');
      });
    rpc
      .call<{ configured: boolean }>('sector/status', { account_id: accountId })
      .then((s) => {
        if (active) setConfigured(s.configured);
      })
      .catch(() => {
        if (active) setConfigured(null);
      });
    return () => {
      active = false;
    };
  }, [rpc, accountId]);

  return (
    <section className="sd-wrap sector-panel" aria-label="赛道内容发现">
      {configured === false && (
        <div className="sd-callout sd-callout--warn" role="status">
          <div>
            <strong>尚未配置知乎开放平台访问凭据</strong>
            <p>
              请先在「模型与设置 → 热点数据源」写入本开发账户的 Access Secret 并核对免费额度，再发起赛道主动检索；您现在仍可先完成赛道词库配置。
            </p>
          </div>
          {onOpenSettings && (
            <StudioButton primary onClick={onOpenSettings}>
              前往配置凭据
            </StudioButton>
          )}
        </div>
      )}

      {error && (
        <div className="sd-callout sd-callout--err" role="alert">
          <span>{error}</span>
        </div>
      )}

      {view && !view.profile && (
        <div className="sd-card">
          <div className="sd-card-head">
            <h2>初始化当前账号的赛道配置</h2>
            <span className="sd-badge sd-badge--warn">尚未配置</span>
          </div>
          <p style={{ margin: 0, fontSize: '13px', color: 'var(--cs-muted)' }}>
            配置当前业务账号的核心关键词、长尾需求词与每日软预算后，即可开启赛道主动检索。可直接载入示范模板后按需微调。
          </p>
          <SectorProfileForm
            rpc={rpc}
            accountId={accountId}
            view={view}
            saved={(next) => {
              setView(next);
              setProfileOpen(false);
            }}
          />
        </div>
      )}

      {view?.profile && (
        <>
          <SectorSearch
            key={view.revision}
            rpc={rpc}
            accountId={accountId}
            profile={view.profile}
            configured={configured}
            onOpenProfile={() => setProfileOpen(true)}
            onTopicCreated={onTopicCreated}
          />
          <StudioModal
            open={profileOpen}
            className="sd-modal"
            title={`赛道词库与预算 · ${view.profile.name}`}
            closeLabel="关闭赛道配置"
            onClose={() => setProfileOpen(false)}
          >
            <SectorProfileForm
              rpc={rpc}
              accountId={accountId}
              view={view}
              saved={(next) => {
                setView(next);
                setProfileOpen(false);
              }}
              onCancel={() => setProfileOpen(false)}
            />
          </StudioModal>
        </>
      )}
    </section>
  );
}
