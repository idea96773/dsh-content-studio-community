import {SectorCredentialCard} from './SectorCredentialCard';
import { useCallback, useEffect, useState } from 'react';
import type { SharedSettingsView } from '@/shared/shared-settings';
import { Icon, type IconName } from '../components/Icon';
import { useStore } from '../store';
import { useAccountContext } from './account-context';
import { StudioButton } from './ui';
import { ImageModelCard, TextModelCard } from './StudioSettingsModels';
import {
  AgentToolsCard,
  HotspotSourcesCard,
  ModelUsageCard,
  SkillsPromptsCard,
  WechatAuthCard,
} from './StudioSettingsExtras';
import './studio-settings.css';

export type StudioSettingsSection = 'llm' | 'images' | 'agent' | 'hotspots' | 'skills' | 'usage' | 'wechat';

type SettingsGroup = 'models' | 'sources' | 'skills-agent' | 'wechat-usage';

function sectionToGroup(section: StudioSettingsSection): SettingsGroup {
  if (section === 'hotspots') return 'sources';
  if (section === 'skills' || section === 'agent') return 'skills-agent';
  if (section === 'wechat' || section === 'usage') return 'wechat-usage';
  return 'models';
}

const GROUPS: ReadonlyArray<{ id: SettingsGroup; label: string; icon: IconName }> = [
  { id: 'models', label: '模型与图像', icon: 'cpu' },
  { id: 'sources', label: '数据源与凭据', icon: 'globe' },
  { id: 'skills-agent', label: 'Skill 与 Agent', icon: 'sparkles' },
  { id: 'wechat-usage', label: '公众号授权与用量', icon: 'shield-check' },
];

export function StudioSettingsPage({ initialSection = 'llm' }: { initialSection?: StudioSettingsSection }) {
  const accountCtx = useAccountContext();
  const { refreshSnapshot, navigate } = useStore();
  const rpc = accountCtx?.strategyRpc;
  const accountId = accountCtx?.directory.current ?? null;
  const accountName = accountCtx?.directory.accounts.find((a) => a.account_id === accountId)?.name ?? '原工作区';

  const [group, setGroup] = useState<SettingsGroup>(() => sectionToGroup(initialSection));
  const [view, setView] = useState<SharedSettingsView | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setGroup(sectionToGroup(initialSection));
  }, [initialSection]);

  const load = useCallback(async () => {
    if (!rpc) return;
    setLoading(true);
    setError('');
    try {
      const next = await rpc.call<SharedSettingsView>('settings/shared/read', { account_id: accountId });
      setView(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc, accountId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleUpdated(next: SharedSettingsView) {
    setView(next);
    await refreshSnapshot();
  }

  return (
    <main className="cs-home cs-set-host" aria-label="模型与设置">
      <div className="cs-set-page cs-set-page--single">
        <header className="cs-heading cs-set-tophead">
          <div>
            <h1>模型与设置</h1>
            <p>当前工作范围：{accountName} · 模型配置全局共享，公众号发布授权按账号严格隔离。</p>
          </div>
          <StudioButton onClick={() => void load()} disabled={loading}>
            <Icon name="refresh-cw" size={16} />
            <span>{loading ? '刷新中…' : '刷新宿主模型目录'}</span>
          </StudioButton>
        </header>

        <div className="cs-set-seg-bar">
          <div className="cs-set-seg-tabs" role="tablist" aria-label="模型与设置分组">
            {GROUPS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={group === tab.id}
                className={group === tab.id ? 'cs-set-seg-tab cs-set-seg-tab--active' : 'cs-set-seg-tab'}
                onClick={() => setGroup(tab.id)}
              >
                <Icon name={tab.icon} size={16} />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>
        </div>

        {error ? (
          <section className="cs-set-card" aria-label="读取设置失败">
            <div className="cs-set-card-head">
              <h2>读取设置失败</h2>
              <span className="cs-set-badge cs-set-badge--err">连接异常</span>
            </div>
            <p className="cs-set-feedback-err" role="alert">{error}</p>
            <div className="cs-set-actions">
              <StudioButton onClick={() => void load()}>重试读取</StudioButton>
            </div>
          </section>
        ) : !view || !rpc ? (
          <section className="cs-set-card" aria-label="正在读取共享设置">
            <div className="cs-set-card-head">
              <h2>正在读取模型与工作台设置</h2>
              <span className="cs-set-badge cs-set-badge--neutral">加载中</span>
            </div>
            <p className="cs-set-feedback-note">正在核对宿主登录状态、文本供应商列表与安全凭据状态…</p>
          </section>
        ) : group === 'models' ? (
          <div className="cs-set-stack">
            <div className="cs-set-ready-strip" aria-label="模型服务就绪总览">
              <div className="cs-set-ready-items">
                <span>
                  <i className={view.harnessAuth.status === 'signed-in' ? 'cs-ready-dot cs-ready-dot--ok' : 'cs-ready-dot'} aria-hidden="true" />
                  Harness：{view.harnessAuth.status === 'signed-in' ? '已登录 DeepSeek' : '未登录 / 未检测'}
                </span>
                <span>·</span>
                <span>
                  文本默认：{view.settings.llmDefault.model ? `${view.settings.llmDefault.provider} / ${view.settings.llmDefault.model}` : '未配置'}
                </span>
                <span>·</span>
                <span>本机凭据：Windows DPAPI 加密</span>
              </div>
            </div>
            <TextModelCard view={view} rpc={rpc} accountId={accountId} onUpdated={handleUpdated} onRefresh={load} />
            <ImageModelCard view={view} rpc={rpc} accountId={accountId} onUpdated={handleUpdated} onRefresh={load} />
          </div>
        ) : group === 'sources' ? (
          <div className="cs-set-stack">
            {accountId && <SectorCredentialCard key={accountId} rpc={rpc} accountId={accountId} />}
            <section className="cs-set-card" aria-label="已接入扩展发现渠道">
              <div className="cs-set-card-head">
                <h2>扩展发现渠道</h2>
                <span className="cs-set-badge cs-set-badge--ok">已接入</span>
              </div>
              <div className="cs-set-plan-list">
                <div className="cs-set-plan-row">
                  <div>
                    <strong>last30days-cn</strong>
                    <span>跨微博、小红书、B站、知乎、抖音、公众号、百度与头条近 30 天综合研判</span>
                  </div>
                  <StudioButton onClick={() => navigate({ kind: 'topic-center', tab: 'last30days' })}>
                    前往研判
                  </StudioButton>
                </div>
                <div className="cs-set-plan-row">
                  <div>
                    <strong>自定义数据源（行业站 / 公众号 / RSS）</strong>
                    <span>公网 HTTPS 白名单接入，支持 RSS / Atom 与 JSON Feed / DailyHot JSON，不默认混入海外榜</span>
                  </div>
                  <StudioButton onClick={() => navigate({ kind: 'topic-center', tab: 'custom-sources' })}>
                    管理数据源
                  </StudioButton>
                </div>
              </div>
            </section>
            <details className="cs-set-fold">
              <summary>高级：自定义热点聚合源地址（可选）</summary>
              <div style={{ marginTop: 12 }}>
                <HotspotSourcesCard view={view} rpc={rpc} accountId={accountId} onUpdated={handleUpdated} />
              </div>
            </details>
          </div>
        ) : group === 'skills-agent' ? (
          <div className="cs-set-stack">
            <SkillsPromptsCard />
            <AgentToolsCard view={view} rpc={rpc} accountId={accountId} onUpdated={handleUpdated} />
          </div>
        ) : (
          <div className="cs-set-stack">
            <WechatAuthCard view={view} />
            <ModelUsageCard rpc={rpc} accountId={accountId} />
          </div>
        )}
      </div>
    </main>
  );
}
