import { useId, useEffect, useState, type FormEvent } from 'react';
import { useStore } from '../store';
import { AccountFields, type AccountProfile } from '@/shared/accounts';
import { useAccountContext } from './account-context';
import { Badge, StudioButton, StudioModal } from './ui';
import { Icon, type IconName } from '../components/Icon';

const empty: AccountFields = { name: '', track: '', platformId: '', notes: '' };
const links: [IconName, string][] = [
  ['users', '账号策划'],
  ['list-checks', '写作 Skill'],
  ['palette', '排版风格'],
  ['folder', '专属资料库'],
  ['link', '发布授权'],
];
const labelStatus = (a: AccountProfile) => (a.status === 'active' ? '启用' : '已归档');
function ProfileForm({
  profile,
  onClose,
  onSaved,
}: {
  profile?: AccountProfile;
  onClose(): void;
  onSaved(id: string): void;
}) {
  const formId = useId();
  const { mutate, busy } = useAccountContext()!;
  const [fields, setFields] = useState<AccountFields>(
    profile
      ? {
          name: profile.name,
          track: profile.track,
          platformId: profile.platformId,
          notes: profile.notes,
        }
      : empty,
  );
  const [error, setError] = useState('');
  function field(key: keyof AccountFields, label: string, max: number) {
    const props = {
      value: fields[key],
      maxLength: max,
      onChange: (e: { target: { value: string } }) => setFields({ ...fields, [key]: e.target.value }),
    };
    return (
      <label className="ac-field">
        {label}
        {key === 'notes' ? (
          <textarea {...props} rows={3} />
        ) : (
          <input {...props} required={key === 'name'} />
        )}
      </label>
    );
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const checked = AccountFields.safeParse(fields);
      if (!checked.success) {
        setError(checked.error.issues[0]?.message ?? '请检查填写内容');
        return;
      }
      const parsed = checked.data;
      const result = profile
        ? await mutate('accounts/edit', {
            id: profile.account_id,
            updatedAt: profile.updatedAt,
            fields: parsed,
          })
        : await mutate('accounts/create', parsed);
      const saved =
        profile?.account_id ?? result.accounts.find((a) => a.name === parsed.name)?.account_id;
      if (saved) onSaved(saved);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <StudioModal
      open
      title={profile ? '编辑档案' : '新增账号'}
      closeLabel="关闭"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={<>
        <StudioButton disabled={busy} onClick={onClose}>
          取消
        </StudioButton>
        <StudioButton primary type="submit" form={formId} disabled={busy}>
          保存档案
        </StudioButton>
      </>}
    >
      <form id={formId} className="ac-form" onSubmit={save}>
        {field('name', '账号名称（必填）', 60)}
        <label className="ac-field">
          所属平台
          <input value="微信公众号" readOnly />
        </label>
        {field('track', '内容赛道', 80)}
        {field('platformId', '公众号 ID（选填）', 100)}
        <div className="ac-field">
          使用状态<small>{profile ? labelStatus(profile) : '启用'} · 在档案详情中归档或恢复</small>
        </div>
        {field('notes', '备注（选填）', 1000)}
        {error && <p role="alert">{error}</p>}
      </form>
    </StudioModal>
  );
}

export function AccountManagement() {
  const ctx = useAccountContext()!;
  const { directory, busy, mutate } = ctx;
  const [view, setView] = useState<'active' | 'archived'>('active');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState('');
  const [form, setForm] = useState<AccountProfile | 'new' | null>(null);
  const [archive, setArchive] = useState<AccountProfile | null>(null);
  const [notice, setNotice] = useState('');
  const list = directory.accounts.filter(
    (a) => a.status === view && a.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  const profile =
    list.find((a) => a.account_id === selected) ??
    list.find((a) => a.account_id === directory.current) ??
    list[0];
  const { navigate } = useStore();
  const [status, setStatus] = useState<{ id: string; label: string }>();
  const viewed = profile?.account_id;
  useEffect(() => {
    if (!viewed) return;
    let latest = 0;
    const refresh = async () => {
      const seq = ++latest;
      try {
        const result = await ctx.strategyRpc.call<{ configured: boolean }>('strategy/status', {
          account_id: viewed,
        });
        if (seq === latest) setStatus({ id: viewed, label: result.configured ? '已配置' : '未配置' });
      } catch {
        if (seq === latest) setStatus({ id: viewed, label: '读取失败' });
      }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      latest++;
      window.removeEventListener('focus', refresh);
    };
  }, [viewed, ctx.strategyRpc]);
  async function openLinked(kind:'strategy'|'skills'|'layout'|'library',label:string) {
    if (!profile) return;
    if (profile.account_id === directory.current) {
      navigate({ kind });
      return;
    }
    if (!window.confirm('切换当前工作账号到「' + profile.name + '」并进入'+label+'？')) return;
    try {
      ctx.remember({ kind });
      await mutate('accounts/select', { id: profile.account_id, expected: directory.current });
    } catch (e) {
      ctx.remember({ kind: 'accounts' });
      noteError(e);
    }
  }
  const current = !!profile && directory.current === profile.account_id;
  const noteError = (e: unknown) => setNotice(e instanceof Error ? e.message : String(e));
  const choose = async () => {
    if (profile)
      try {
        await mutate('accounts/select', { id: profile.account_id, expected: directory.current });
      } catch (e) {
        noteError(e);
      }
  };
  const doArchive = async () => {
    if (archive)
      try {
        await mutate('accounts/archive', {
          id: archive.account_id,
          expected: directory.current,
          updatedAt: archive.updatedAt,
        });
        setArchive(null);
        setNotice('账号已归档');
      } catch (e) {
        setArchive(null);
        noteError(e);
      }
  };
  const restore = async () => {
    if (profile)
      try {
        await mutate('accounts/restore', { id: profile.account_id, updatedAt: profile.updatedAt });
        setView('active');
        setSelected(profile.account_id);
        setNotice('账号已恢复启用');
      } catch (e) {
        noteError(e);
      }
  };
  return (
    <div className="cs-home ac-page">
      <header className="cs-heading">
        <div>
          <h1>账号管理</h1>
          <p>管理本地账号档案，为每个账号独立配置内容生产规则。</p>
        </div>
        <StudioButton primary onClick={() => setForm('new')}>
          <Icon name="plus" /> 新增账号
        </StudioButton>
      </header>
      {notice && (
        <p role="status" className="ac-notice">
          {notice}
        </p>
      )}
      <div className="ac-columns">
        <section className="cs-card ac-list" aria-label="账号列表">
          <header>
            <h2>账号列表</h2>
            <select
              aria-label="筛选账号状态"
              value={view}
              onChange={(e) => {
                setView(e.target.value as typeof view);
                setNotice('');
              }}
            >
              <option value="active">启用账号</option>
              <option value="archived">已归档账号</option>
            </select>
          </header>
          <label className="ac-search">
            <Icon name="search" />
            <input
              aria-label="搜索账号名称"
              placeholder="搜索账号名称"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="ac-items">
            {list.map((a) => (
              <button
                className="ac-item"
                type="button"
                aria-pressed={profile?.account_id === a.account_id}
                key={a.account_id}
                onClick={() => {
                  setSelected(a.account_id);
                  setNotice('');
                }}
              >
                <i aria-hidden="true">{Array.from(a.name)[0]}</i>
                <span>
                  <b>{a.name}</b>
                  <small>微信公众号 · {a.track || '赛道未填写'}</small>
                </span>
                <Badge>{directory.current === a.account_id ? '当前账号' : labelStatus(a)}</Badge>
              </button>
            ))}
            {!list.length && (
              <p className="ac-blank">
                {search ? '没有匹配的账号' : view === 'archived' ? '暂无归档账号' : '暂无启用账号'}
              </p>
            )}
          </div>
          <footer>
            共 {list.length} 个{view === 'active' ? '启用' : '归档'}账号
          </footer>
        </section>
        <section className="cs-card ac-detail" aria-label="账号档案">
          {profile ? (
            <>
              <header>
                <h2>{profile.name}</h2>
                {current && <Badge>当前账号</Badge>}
                <div className="ac-actions">
                  {!current && profile.status === 'active' && (
                    <StudioButton disabled={busy} onClick={() => void choose()}>
                      设为当前账号
                    </StudioButton>
                  )}
                  <StudioButton onClick={() => setForm(profile)}>
                    <Icon name="pen-line" /> 编辑档案
                  </StudioButton>
                </div>
              </header>
              <h3>基础档案</h3>
              <dl className="ac-facts">
                {(
                  [
                    ['账号名称', profile.name],
                    ['所属平台', profile.platform],
                    ['内容赛道', profile.track],
                    ['公众号 ID', profile.platformId],
                    ['使用状态', <Badge key="state">{labelStatus(profile)}</Badge>],
                    ['备注', profile.notes],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} data-field={k}>
                    <dt>{k}</dt>
                    <dd>{v || '未填写'}</dd>
                  </div>
                ))}
              </dl>
              <h3>关联配置</h3>
              <ul className="ac-links">
                {links.map(([icon, name]) => (
                  <li key={name}>
                    <Icon name={icon} />
                    {name !== '发布授权' ? (
                      <button
                        type="button"
                        className="st-detail-link"
                        disabled={profile.status !== 'active'}
                        onClick={() => void openLinked(name==='账号策划'?'strategy':name==='写作 Skill'?'skills':name==='排版风格'?'layout':'library',name)}
                      >
                        {name}
                      </button>
                    ) : (
                      <span>{name}</span>
                    )}
                    <small>
                      {name === '账号策划'
                        ? status?.id === viewed
                          ? status?.label
                          : '读取中'
                        : name === '发布授权'
                          ? '未绑定'
                          : '打开配置'}
                    </small>
                  </li>
                ))}
              </ul>
              <footer>
                <span>
                  <Icon name="circle-alert" /> 本地账号档案不等于公众号发布授权。
                </span>
                {profile.status === 'active' ? (
                  <StudioButton onClick={() => setArchive(profile)}>
                    <Icon name="archive" /> 归档账号
                  </StudioButton>
                ) : (
                  <StudioButton disabled={busy} onClick={() => void restore()}>
                    恢复启用
                  </StudioButton>
                )}
              </footer>
            </>
          ) : (
            <div className="ac-empty">
              <Icon name="users" size={20} />
              <h2>{directory.accounts.length ? '请选择账号查看档案' : '还没有账号档案'}</h2>
              <p>
                {directory.accounts.length
                  ? '在左侧列表中选择账号。'
                  : '点「新增账号」建立第一个本地档案。原有草稿仍在原工作区。'}
              </p>
            </div>
          )}
        </section>
      </div>
      {form && (
        <ProfileForm
          profile={form === 'new' ? undefined : form}
          onClose={() => setForm(null)}
          onSaved={(id) => {
            setSelected(id);
            setSearch('');
            if (form === 'new') setView('active');
            setNotice('档案已保存');
          }}
        />
      )}
      <StudioModal
        open={!!archive}
        title="归档账号"
        closeLabel="取消"
        onClose={() => {
          if (!busy) setArchive(null);
        }}
        footer={<>
          <StudioButton disabled={busy} onClick={() => setArchive(null)}>
            取消
          </StudioButton>
          <StudioButton primary disabled={busy} onClick={() => void doArchive()}>
            确认归档
          </StudioButton>
        </>}
      >
        <p>确认归档「{archive?.name}」？历史稿件和配置将保留。归档后可在已归档账号中恢复。</p>
        {archive?.account_id === directory.current && <p>这是当前工作账号。归档后将返回原工作区。</p>}
      </StudioModal>
    </div>
  );
}
