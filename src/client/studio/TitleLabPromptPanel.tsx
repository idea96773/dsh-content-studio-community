import { useState, type FormEvent } from 'react';
import {
  TITLE_MODE_META,
  type TitleMode,
  type TitlePromptOverview,
  type TitlePromptReadResult,
} from '@/shared/title-lab';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton, StudioModal } from './ui';

const STATUS_LABELS = {
  ready: '原件已就绪',
  missing: '未找到原件',
  'hash-mismatch': 'SHA-256 需人工确认',
  unreadable: '原件无法读取',
  'invalid-path': '路径配置无效',
} as const;

const SOURCE_LABELS = {
  env: '宿主环境变量',
  configured: '本机路径配置',
  default: '默认目录检测',
  bundled: '随插件同步的原件',
} as const;

export function TitleLabPromptPanel({
  rpc,
  accountId,
  mode,
  overview,
  loading,
  onReload,
  onUpdated,
  onOpenSettings,
}: {
  rpc: WewriteRpc;
  accountId: string;
  mode: TitleMode;
  overview: TitlePromptOverview | null;
  loading: boolean;
  onReload(): void;
  onUpdated(next: TitlePromptOverview): void;
  onOpenSettings(): void;
}) {
  const meta = TITLE_MODE_META[mode];
  const prompt = overview?.modes[mode] ?? null;
  const textModel = overview?.textModel ?? null;

  const [configOpen, setConfigOpen] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [confirmNewVersion, setConfirmNewVersion] = useState(false);
  const [versionLabel, setVersionLabel] = useState('');
  const [confirmedSha256, setConfirmedSha256] = useState('');
  const [saving, setSaving] = useState(false);
  const [configError, setConfigError] = useState('');
  const [configNotice, setConfigNotice] = useState('');

  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerLoading, setViewerLoading] = useState(false);
  const [viewerError, setViewerError] = useState('');
  const [viewerData, setViewerData] = useState<TitlePromptReadResult | null>(null);

  function openConfig() {
    setConfigOpen((open) => {
      const next = !open;
      if (next) {
        setPathInput(prompt?.envOverrideActive ? '' : prompt?.configuredPath ?? prompt?.resolvedPath ?? '');
        setConfirmNewVersion(false);
        setVersionLabel('');
        setConfirmedSha256('');
        setConfigError('');
        setConfigNotice('');
      }
      return next;
    });
  }

  async function openViewer() {
    setViewerOpen(true);
    setViewerLoading(true);
    setViewerError('');
    setViewerData(null);
    try {
      const result = await rpc.call<TitlePromptReadResult>('titles/prompt/read', {
        account_id: accountId,
        mode,
      });
      setViewerData(result);
    } catch (error) {
      setViewerError(error instanceof Error ? error.message : String(error));
    } finally {
      setViewerLoading(false);
    }
  }

  async function saveConfig(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setConfigError('');
    setConfigNotice('');
    try {
      const next = await rpc.call<TitlePromptOverview>('titles/prompt/configure', {
        account_id: accountId,
        mode,
        path: pathInput.trim(),
        ...(confirmNewVersion ? { confirmNewVersion: true, versionLabel: versionLabel.trim(), confirmedSha256: confirmedSha256.trim() } : {}),
      });
      onUpdated(next);
      setConfigNotice(next.modes[mode].status === 'ready' ? '当前原件已通过 SHA-256 校验。' : next.modes[mode].message);
      setConfirmNewVersion(false);
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function resetConfig() {
    if (saving) return;
    setSaving(true);
    setConfigError('');
    setConfigNotice('');
    try {
      const next = await rpc.call<TitlePromptOverview>('titles/prompt/configure', {
        account_id: accountId,
        mode,
        reset: true,
      });
      onUpdated(next);
      setPathInput('');
      setConfirmNewVersion(false);
      setVersionLabel('');
      setConfigNotice('已恢复默认原件检测与内置登记版本。');
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="tl-method-card" aria-label="标题方法与原件配置">
      <div className="tl-method-head">
        <div className="tl-method-copy">
          <div className="tl-method-title-row">
            <strong>{meta.label}</strong>
            {meta.skillId && <span className="tl-chip">Skill · {meta.skillId}</span>}
            {prompt && (
              <span
                className="tl-state"
                data-state={prompt.status === 'ready' ? 'ok' : 'wait'}
              >
                {STATUS_LABELS[prompt.status]}
              </span>
            )}
            {textModel && (
              <span
                className="tl-state"
                data-state={textModel.configured ? 'ok' : 'wait'}
              >
                {textModel.configured ? `已保存模型 · ${textModel.provider} / ${textModel.model}` : '文本模型未配置'}
              </span>
            )}
          </div>
          <p className="tl-method-desc">{meta.summary}</p>
          <div className="tl-method-meta">
            <span>适用赛道：{meta.suitableTrack}</span>
            <span>输出结构：{meta.outputRule}</span>
            {prompt && (
              <span>
                登记版本：{prompt.expectedVersion} · SHA-256 {prompt.expectedSha256.slice(0, 12)}… · 来源：{SOURCE_LABELS[prompt.source]}
              </span>
            )}
          </div>
        </div>
        <div className="tl-method-actions">
          <StudioButton
            disabled={loading || !prompt || prompt.status !== 'ready'}
            onClick={() => void openViewer()}
          >
            <Icon name="eye" size={12} />
            查看原件全文
          </StudioButton>
          <StudioButton disabled={loading} onClick={openConfig}>
            <Icon name="folder" size={12} />
            {configOpen ? '收起路径配置' : '配置原件路径'}
          </StudioButton>
          <StudioButton disabled={loading} onClick={onReload}>
            <Icon name="refresh-cw" size={12} />
            重新检测
          </StudioButton>
          <StudioButton onClick={onOpenSettings}>
            <Icon name="settings" size={12} />
            前往模型与设置
          </StudioButton>
        </div>
      </div>

      {prompt && prompt.status !== 'ready' && (
        <div className="tl-method-alert" role="status">
          <Icon name="shield-alert" size={16} />
          <div>
            <strong>{STATUS_LABELS[prompt.status]}</strong>
            <p>{prompt.message}</p>
            {prompt.actualSha256 && (
              <p className="tl-mono">检测到本机文件 SHA-256：{prompt.actualSha256}</p>
            )}
            <p>
              恢复方式：点击上方「配置原件路径」填写本机授权原件的绝对文件路径，或在宿主环境变量中设置{' '}
              <code>{prompt.envVar}</code> 后重新检测。系统不会自动虚构或改写未授权原件。
            </p>
          </div>
        </div>
      )}

      {textModel && !textModel.configured && (
        <div className="tl-method-alert" role="status">
          <Icon name="cpu" size={16} />
          <div>
            <strong>尚未选择默认文本模型</strong>
            <p>标题生成需要通过 Harness 文本模型执行。请点击「前往模型与设置」选择 DeepSeek 或其他已配置文本模型后再生成。</p>
          </div>
        </div>
      )}

      {configOpen && (
        <form className="tl-config-form" onSubmit={(e) => void saveConfig(e)}>
          {prompt?.envOverrideActive && (
            <div className="tl-notice" role="status">
              当前宿主环境变量 <code>{prompt.envVar}</code> 已生效，优先级高于下方本机路径配置；若需改用界面路径，请先取消该环境变量。
            </div>
          )}
          <label>
            本机原件绝对文件路径
            <input
              type="text"
              disabled={prompt?.envOverrideActive}
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder={
                mode === 'feishu'
                  ? '例如：D:\\Materials\\飞书标题提示词_原文.txt'
                  : '请选择本地 SKILL.md'
              }
            />
          </label>
          <div className="tl-config-register">
            <label className="tl-check">
              <input
                type="checkbox"
                checked={confirmNewVersion}
                onChange={(e) => setConfirmNewVersion(e.target.checked)}
              />
              若原件内容已更新且 SHA-256 与内置登记不同，我已人工核对本机原件真实性并确认登记为新版本
            </label>
            {confirmNewVersion && (
              <>
                <p>更新版本须使用本模式的默认原件位置，或由宿主环境变量 <code>{meta.envVar}</code> 指定专用文件。{mode === 'skill' ? 'Markdown 原件的 front matter 名称须为 baokuan-title-generator。' : 'TXT 原件首行须标明标题方法。'}</p>
                <label>
                  新版本标识（用于批次溯源）
                  <input
                    type="text"
                    required
                    value={versionLabel}
                    onChange={(e) => setVersionLabel(e.target.value)}
                    placeholder={mode === 'feishu' ? '例如：feishu-2026-12-v2' : '例如：baokuan-title-generator-v2'}
                  />
                </label>
                <label>
                  已核对原件的完整 SHA-256
                  <input type="text" value={confirmedSha256} required pattern="[A-Fa-f0-9]{64}"
                    onChange={(e) => setConfirmedSha256(e.target.value)} />
                </label>
              </>
            )}
          </div>
          {configError && <div className="tl-error" role="alert">{configError}</div>}
          {configNotice && <div className="tl-notice" role="status">{configNotice}</div>}
          <div className="tl-actions">
            <StudioButton disabled={saving} onClick={() => void resetConfig()}>
              <Icon name="rotate-ccw" size={12} />
              恢复默认检测
            </StudioButton>
            <StudioButton primary type="submit" disabled={saving || (!prompt?.envOverrideActive && !pathInput.trim())}>
              {saving ? '校验并保存中…' : '校验并保存路径'}
            </StudioButton>
          </div>
        </form>
      )}

      <StudioModal
        open={viewerOpen}
        title={`${meta.label} · 原始提示词原件（只读）`}
        closeLabel="关闭"
        onClose={() => setViewerOpen(false)}
      >
        <div className="tl-prompt-viewer">
          {viewerLoading && <p>正在校验并读取本机原件…</p>}
          {viewerError && <div className="tl-error" role="alert">{viewerError}</div>}
          {viewerData && (
            <>
              <dl className="tl-facts">
                <dt>登记版本</dt>
                <dd>{viewerData.promptVersion}</dd>
                <dt>SHA-256</dt>
                <dd className="tl-mono">{viewerData.promptSha256}</dd>
                <dt>来源与大小</dt>
                <dd>{SOURCE_LABELS[viewerData.source]} · {viewerData.byteLength} 字节</dd>
              </dl>
              <pre className="tl-prompt-pre">{viewerData.text}</pre>
            </>
          )}
        </div>
      </StudioModal>
    </section>
  );
}
