import { useEffect, useState } from 'react';
import { usageMonth, type UsageRow } from '@/shared/model-usage';
import type { SharedSettingsView } from '@/shared/shared-settings';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import { DisciplineSection, ProxySection, WechatSection } from '../panels/settings-sections';
import { StudioButton } from './ui';

interface ExtraProps {
  view: SharedSettingsView;
  rpc: WewriteRpc;
  accountId: string | null;
  onUpdated: (next: SharedSettingsView) => Promise<void> | void;
}

export function AgentToolsCard({ view, rpc, accountId, onUpdated }: ExtraProps) {
  const [enabled, setEnabled] = useState(view.settings.agentToolsEnabled);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setEnabled(view.settings.agentToolsEnabled);
  }, [view.settings.agentToolsEnabled]);

  async function toggle(nextEnabled: boolean) {
    setSaving(true);
    setNotice('');
    setError('');
    try {
      const next = await rpc.call<SharedSettingsView>('settings/shared/save', {
        account_id: accountId,
        agentToolsEnabled: nextEnabled,
      });
      await onUpdated(next);
      setNotice(nextEnabled ? '已开启 Harness 原生 Agent 工具接入（对所有账号生效）。' : '已关闭 Harness 原生 Agent 工具接入。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="cs-set-strip cs-set-strip--four" aria-label="Agent 工具状态概览">
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">原生 Agent 工具状态</span>
          <span className={enabled ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--neutral'}>
            {enabled ? '已开启' : '已关闭'}
          </span>
          <span className="cs-set-stat-note">供左侧 Harness 对话调用受控策划能力</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">配置作用域</span>
          <span className="cs-set-stat-value">所有账号共享</span>
          <span className="cs-set-stat-note">执行时自动锁定当前选中业务账号</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">写入门禁</span>
          <span className="cs-set-badge cs-set-badge--ok">草案待确认</span>
          <span className="cs-set-stat-note">所有策划结果均先保存草案，人工确认后应用</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">安全红线</span>
          <span className="cs-set-badge cs-set-badge--ok">零密钥暴露</span>
          <span className="cs-set-stat-note">禁止读取凭据、禁止跨账号与自动群发</span>
        </div>
      </section>

      <div className="cs-set-split">
        <section className="cs-set-card" aria-label="AI 助手与 Harness 原生 Agent 工具开关">
          <div className="cs-set-card-head">
            <h2>AI 助手与 Harness 原生 Agent 工具</h2>
            <span className={enabled ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--neutral'}>
              {enabled ? '已开启' : '已关闭'}
            </span>
          </div>
          <p className="cs-set-feedback-note">
            开启后，您可以在左侧 DeepSeek Harness 原生 AI 对话中直接讨论业务定位、内容支柱、起号计划和选题策略，AI 可通过受控工具读取当前账号上下文并生成待确认草案。
          </p>
          <div className="cs-set-actions">
            <StudioButton primary={!enabled} disabled={saving} onClick={() => void toggle(!enabled)}>
              {saving ? '保存中…' : enabled ? '关闭 Agent 工具接入' : '开启 Agent 工具接入'}
            </StudioButton>
          </div>
          {notice ? <p className="cs-set-feedback-ok" role="status">{notice}</p> : null}
          {error ? <p className="cs-set-feedback-err" role="alert">{error}</p> : null}
        </section>

        <aside className="cs-set-card" aria-label="Agent 工具权限边界">
          <div className="cs-set-card-head">
            <h2>受控权限边界</h2>
            <span className="cs-set-badge cs-set-badge--neutral">只读与草案</span>
          </div>
          <div className="cs-set-guide-box">
            <strong>允许执行的能力</strong>
            <ul>
              <li>读取当前活动账号的定位、栏目与历史起号计划摘要。</li>
              <li>提交账号策划草案与起号阶段建议，供用户在界面人工审阅并采纳。</li>
            </ul>
          </div>
          <div className="cs-set-guide-box">
            <strong>严格禁止的行为</strong>
            <ul>
              <li>绝不读取任何 API Key、Cookie 或微信公众号 AppSecret。</li>
              <li>绝不跨账号读写数据，绝不绕过人工门禁直接发布或群发。</li>
            </ul>
          </div>
        </aside>
      </div>
    </>
  );
}

export function HotspotSourcesCard({ view, rpc, accountId, onUpdated }: ExtraProps) {
  const { navigate } = useStore();
  const [aggregatorUrl, setAggregatorUrl] = useState(view.settings.hotspotAggregatorUrl);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setAggregatorUrl(view.settings.hotspotAggregatorUrl);
  }, [view.settings.hotspotAggregatorUrl]);

  async function save() {
    setSaving(true);
    setNotice('');
    setError('');
    try {
      const next = await rpc.call<SharedSettingsView>('settings/shared/save', {
        account_id: accountId,
        hotspotAggregatorUrl: aggregatorUrl.trim(),
      });
      await onUpdated(next);
      setNotice('已保存热点聚合源地址（所有网络抓取仍严格执行公网 HTTPS 与 SSRF 拦截）。');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="cs-set-split">
      <section className="cs-set-card" aria-label="热点数据源配置">
        <div className="cs-set-card-head">
          <h2>热点数据源配置</h2>
          <span className={aggregatorUrl.trim() ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--neutral'}>
            {aggregatorUrl.trim() ? '已配置自定义聚合源' : '使用内置默认源'}
          </span>
        </div>

        <p className="cs-set-feedback-note">
          默认已内置公网官方热点源；如需扩展微博、知乎、百度或行业榜单，可在此填写 DailyHotApi 兼容的公网 HTTPS 聚合源地址。
        </p>

        <div className="cs-set-form">
          <label className="cs-set-field">
            <span>自定义聚合源地址（DailyHotApi 兼容 JSON 接口）</span>
            <input
              type="url"
              aria-label="自定义热点聚合源地址"
              value={aggregatorUrl}
              placeholder="https://example.com/hotlist.json"
              onChange={(e) => setAggregatorUrl(e.target.value)}
            />
            <small>留空保存即恢复仅使用内置默认热点源；禁止填写内网地址或本地回环地址。</small>
          </label>

          <div className="cs-set-actions">
            <StudioButton primary disabled={saving} onClick={() => void save()}>
              {saving ? '保存中…' : '保存数据源地址'}
            </StudioButton>
            <StudioButton onClick={() => navigate({ kind: 'topic-center' })}>
              <Icon name="globe" size={16} />
              <span>前往选题中心 · 热点研究</span>
            </StudioButton>
          </div>

          {notice ? <p className="cs-set-feedback-ok" role="status">{notice}</p> : null}
          {error ? <p className="cs-set-feedback-err" role="alert">{error}</p> : null}
        </div>
      </section>

      <aside className="cs-set-card" aria-label="热点抓取安全说明">
        <div className="cs-set-card-head">
          <h2>数据源与抓取安全</h2>
          <span className="cs-set-badge cs-set-badge--ok">SSRF 防护</span>
        </div>
        <div className="cs-set-guide-box">
          <strong>内置与多源诊断</strong>
          <span>
            在「选题中心 → 赛道热点」主动更新线索，或在「自定义数据源」查看已添加的订阅源。
          </span>
        </div>
        <div className="cs-set-guide-box">
          <strong>网络边界</strong>
          <span>
            所有自定义聚合源均需走公网 HTTPS，受响应体大小、超时与私网地址拦截保护，确保本机与局域网安全。
          </span>
        </div>
      </aside>
    </div>
  );
}

export function SkillsPromptsCard() {
  const { navigate } = useStore();
  return (
    <div className="cs-set-split">
      <section className="cs-set-card" aria-label="本地 Skill 与标题提示词原件">
        <div className="cs-set-card-head">
          <h2>本地 Skill 与标题提示词原件</h2>
          <span className="cs-set-badge cs-set-badge--ok">SHA-256 原件校验</span>
        </div>

        <p className="cs-set-feedback-note">
          所有提示词方法论原件与写作 Skill 均可在 Content Studio 内部直接查看、切换与校验，无需手动翻找目录或退出工作台。
        </p>

        <div className="cs-set-skill-list">
          <div className="cs-set-skill-item">
            <div>
              <strong>标题实验室原件配置（通用标题与增强标题 Skill）</strong>
              <p>查看原件路径、SHA-256 指纹与完整提示词预览，并切换默认标题生成模式。</p>
            </div>
            <StudioButton primary onClick={() => navigate({ kind: 'titles' })}>
              打开标题实验室
            </StudioButton>
          </div>
          <div className="cs-set-skill-item">
            <div>
              <strong>本地写作 Skill 管理</strong>
              <p>管理工作区内已登记的本地写作 Skill、版本清单与启停状态。</p>
            </div>
            <StudioButton onClick={() => navigate({ kind: 'skills' })}>进入 Skill 管理</StudioButton>
          </div>
        </div>
      </section>

      <aside className="cs-set-card" aria-label="原件保护原则">
        <div className="cs-set-card-head">
          <h2>原件保护原则</h2>
          <span className="cs-set-badge cs-set-badge--neutral">只读校验</span>
        </div>
        <div className="cs-set-guide-box">
          <strong>绝不静默改写原始方法论</strong>
          <span>
            登记的飞书标题 SOP 原件与增强标题 Skill 原件在读取时会校验 SHA-256 指纹；系统只在运行时按所选模式加载，不覆盖用户的原始文档内容。
          </span>
        </div>
      </aside>
    </div>
  );
}

export function ModelUsageCard({ rpc, accountId }: { rpc: WewriteRpc; accountId: string | null }) {
  const { navigate } = useStore();
  const [month, setMonth] = useState(() => usageMonth(new Date()));
  const [rows, setRows] = useState<UsageRow[]>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    const op = new AbortController();
    setRows(undefined);
    setError('');
    void rpc
      .call<UsageRow[]>('models/usage', { account_id: accountId, month }, op.signal)
      .then((res) => {
        if (!op.signal.aborted) setRows(res);
      })
      .catch((err) => {
        if (!op.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      });
    return () => op.abort();
  }, [rpc, accountId, month, refresh]);

  const totalSuccess = (rows ?? []).reduce((sum, row) => sum + row.successful, 0);
  const totalFailed = (rows ?? []).reduce((sum, row) => sum + row.failed, 0);
  const totalSec = Math.round((rows ?? []).reduce((sum, row) => sum + row.elapsedMs, 0) / 1000);

  return (
    <>
      <section className="cs-set-strip cs-set-strip--four" aria-label="模型用量汇总">
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">统计月份</span>
          <span className="cs-set-stat-value">{month}</span>
          <span className="cs-set-stat-note">按当前业务账号统计</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">成功调用次数</span>
          <span className="cs-set-stat-value">{accountId ? totalSuccess : '—'}</span>
          <span className="cs-set-stat-note">含文本与图像成功记录</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">异常调用次数</span>
          <span className="cs-set-stat-value">{accountId ? totalFailed : '—'}</span>
          <span className="cs-set-stat-note">便于定位接口或额度问题</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">累计模型耗时</span>
          <span className="cs-set-stat-value">{accountId ? `${totalSec} 秒` : '—'}</span>
          <span className="cs-set-stat-note">真实费用可登记至运营复盘</span>
        </div>
      </section>

      <section className="cs-set-card" aria-label="模型用量明细">
        <div className="cs-set-card-head">
          <h2>模型用量与费用明细</h2>
          <div className="cs-set-actions">
            {accountId ? (
              <StudioButton onClick={() => setRefresh((n) => n + 1)}>
                <Icon name="refresh-cw" size={16} />
                <span>刷新统计</span>
              </StudioButton>
            ) : null}
            <StudioButton onClick={() => navigate({ kind: 'feedback' })}>进入运营复盘登记费用</StudioButton>
          </div>
        </div>

        {!accountId ? (
          <div className="cs-set-empty">
            <strong>当前处于原工作区视图</strong>
            <span>请先在右上角切换至具体业务账号，即可按月查看该账号的文本与图像模型调用统计。</span>
          </div>
        ) : (
          <>
            <div className="cs-set-form">
              <label className="cs-set-field">
                <span>统计月份</span>
                <input
                  type="month"
                  aria-label="统计月份"
                  value={month}
                  onChange={(e) => {
                    if (e.target.value) setMonth(e.target.value);
                  }}
                />
              </label>
            </div>

            {error ? (
              <p className="cs-set-feedback-err" role="alert">{error}</p>
            ) : !rows ? (
              <p className="cs-set-feedback-note">正在读取该月份模型调用记录…</p>
            ) : rows.length > 0 ? (
              <div className="cs-set-chain-list">
                {rows.map((row) => (
                  <div key={[row.kind, row.provider, row.model].join('/')} className="cs-set-chain-row">
                    <div className="cs-set-chain-info">
                      <strong>
                        {row.provider} / {row.model}
                      </strong>
                      <small>
                        {row.kind === 'text' ? '文本模型' : '图像模型'} · 最近调用 {new Date(row.lastAt).toLocaleString()}
                      </small>
                    </div>
                    <div className="cs-set-actions">
                      <span className="cs-set-badge cs-set-badge--ok">成功 {row.successful}</span>
                      {row.failed > 0 ? (
                        <span className="cs-set-badge cs-set-badge--err">异常 {row.failed}</span>
                      ) : (
                        <span className="cs-set-badge cs-set-badge--neutral">异常 0</span>
                      )}
                      <span className="cs-set-badge cs-set-badge--neutral">
                        总耗时 {Math.round(row.elapsedMs / 1000)} 秒
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="cs-set-empty">
                <strong>{month} 尚无已记录的模型调用</strong>
                <span>在标题实验室、起号计划、文章生产或视觉工作室实际调用模型后，这里会自动汇总统计。</span>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}

export function WechatAuthCard({ view }: { view: SharedSettingsView }) {
  const { snapshot, rpc, refreshSnapshot } = useStore();
  return (
    <>
      <section className="cs-set-strip cs-set-strip--four" aria-label="公众号授权安全边界">
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">当前账号绑定状态</span>
          <span className={view.wechatStatus.bound ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--warn'}>
            {view.wechatStatus.bound ? '已绑定（锁定草稿箱）' : '未绑定'}
          </span>
          <span className="cs-set-stat-note">仅作用于当前选中账号</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">凭据隔离策略</span>
          <span className="cs-set-badge cs-set-badge--ok">按账号独立隔离</span>
          <span className="cs-set-stat-note">绝不与共享模型配置混用</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">发布模式</span>
          <span className="cs-set-stat-value">仅推送草稿箱</span>
          <span className="cs-set-stat-note">必须由人工在公众号后台确认发布</span>
        </div>
        <div className="cs-set-stat">
          <span className="cs-set-stat-label">自动群发</span>
          <span className="cs-set-badge cs-set-badge--ok">永久禁用</span>
          <span className="cs-set-stat-note">符合内容安全与医疗合规要求</span>
        </div>
      </section>

      <section className="cs-set-card" aria-label="公众号发布授权配置">
        <div className="cs-set-card-head">
          <h2>公众号发布授权状态</h2>
          <span className={view.wechatStatus.bound ? 'cs-set-badge cs-set-badge--ok' : 'cs-set-badge cs-set-badge--neutral'}>
            {view.wechatStatus.bound ? '已绑定' : '未绑定'}
          </span>
        </div>
        <p className="cs-set-feedback-note">{view.wechatStatus.note}</p>
        {view.wechatStatus.canManageHere && snapshot.status === 'ready' ? (
          <div className="cs-set-wechat-box">
            <WechatSection config={snapshot.data.config} rpc={rpc} onSaved={refreshSnapshot} />
            <ProxySection config={snapshot.data.config} rpc={rpc} onSaved={refreshSnapshot} />
            <DisciplineSection />
          </div>
        ) : (
          <div className="cs-set-empty">
            <strong>账号级隔离保护</strong>
            <span>当前业务账号使用独立公众号凭据域；如需修改本账号的公众号绑定，请通过该账号的独立授权入口完成，避免误改其他账号凭据。</span>
          </div>
        )}
      </section>
    </>
  );
}
