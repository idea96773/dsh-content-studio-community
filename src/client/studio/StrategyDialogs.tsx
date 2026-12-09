import { useId, useState } from 'react';
import type { Column, Strategy } from '@/shared/strategy';
import { Icon } from '../components/Icon';
import { StudioButton, StudioModal } from './ui';
import { previewTemplate, roles, templateNames, type TemplateKind } from './strategy-templates';

export function move<T>(rows: T[], from: number, by: number) {
  const target = from + by;
  if (target < 0 || target >= rows.length) return rows;
  const next = [...rows];
  [next[from], next[target]] = [next[target], next[from]];
  return next;
}
export function Order({
  index,
  length,
  name,
  onMove,
}: {
  index: number;
  length: number;
  name: string;
  onMove: (by: number) => void;
}) {
  return (
    <span className="st-order">
      {([-1, 1] as const).map((by) => (
        <button
          type="button"
          key={by}
          aria-label={(by === -1 ? '上移' : '下移') + name}
          disabled={index + by < 0 || index + by >= length}
          onClick={() => onMove(by)}
        >
          <Icon name={by === -1 ? 'chevron-up' : 'chevron-down'} size={12} />
        </button>
      ))}
    </span>
  );
}
export function AxisDialog({
  s,
  change,
  close,
}: {
  s: Strategy;
  change: (s: Strategy) => void;
  close: () => void;
}) {
  const [name, setName] = useState('');
  function toggle(i: number) {
    const axis = s.axes[i];
    const linked = s.columns.filter((c) => c.active && c.axisId === axis.id);
    if (
      axis.active &&
      linked.length &&
      !window.confirm('停用「' + axis.name + '」将一并停用 ' + linked.length + ' 个栏目。继续？')
    )
      return;
    change({
      ...s,
      axes: s.axes.map((a, n) => (n === i ? { ...a, active: !a.active } : a)),
      columns: s.columns.map((c) => (axis.active && c.axisId === axis.id ? { ...c, active: false } : c)),
    });
  }
  return (
    <StudioModal open title="管理内容主轴" closeLabel="关闭" onClose={close}
      footer={<>
        <StudioButton primary onClick={close}>
          完成
        </StudioButton>
      </>}
    >
      <div className="st-dialog">
        {s.axes.map((a, i) => (
          <div className="st-axis-edit" key={a.id}>
            <input
              aria-label={'第' + (i + 1) + '个主轴名称'}
              maxLength={100}
              value={a.name}
              onChange={(e) =>
                change({
                  ...s,
                  axes: s.axes.map((row, j) => (j === i ? { ...row, name: e.target.value } : row)),
                })
              }
            />
            <Order
              index={i}
              length={s.axes.length}
              name={a.name}
              onMove={(by) => change({ ...s, axes: move(s.axes, i, by) })}
            />
            <button type="button" onClick={() => toggle(i)}>
              {a.active ? '停用' : '恢复'}
            </button>
          </div>
        ))}
        <form
          className="st-axis-edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            change({
              ...s,
              axes: [...s.axes, { id: crypto.randomUUID(), active: true, name: name.trim(), percent: 0 }],
            });
            setName('');
          }}
        >
          <input
            aria-label="新主轴名称"
            placeholder="新主轴名称"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <StudioButton type="submit" disabled={!name.trim()}>
            新增主轴
          </StudioButton>
        </form>
      </div>
    </StudioModal>
  );
}
export function ColumnDialog({
  s,
  column,
  commit,
  close,
}: {
  s: Strategy;
  column?: Column;
  commit: (c: Column) => void;
  close: () => void;
}) {
  const formId = useId();
  const [v, set] = useState<Column>(
    () =>
      column ?? {
        id: crypto.randomUUID(),
        active: true,
        name: '',
        direction: '',
        axisId: s.axes.find((a) => a.active)?.id ?? '',
      },
  );
  return (
    <StudioModal open title={column ? '编辑栏目' : '新增栏目'} closeLabel="关闭" onClose={close}
      footer={<>
        <StudioButton onClick={close}>取消</StudioButton>
        <StudioButton primary type="submit" form={formId} disabled={!v.name.trim() || !v.axisId}>
          确认栏目
        </StudioButton>
      </>}
    >
      <form id={formId}
        className="st-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (v.name.trim() && v.axisId) commit({ ...v, name: v.name.trim() });
        }}
      >
        <label>
          栏目名称
          <input
            autoFocus
            required
            maxLength={100}
            value={v.name}
            onChange={(e) => set({ ...v, name: e.target.value })}
          />
        </label>
        <label>
          内容方向
          <textarea
            rows={3}
            maxLength={3000}
            value={v.direction}
            onChange={(e) => set({ ...v, direction: e.target.value })}
          />
        </label>
        <label>
          所属内容主轴
          <select required value={v.axisId} onChange={(e) => set({ ...v, axisId: e.target.value })}>
            {!v.axisId && <option value="">请先新增主轴</option>}
            {s.axes
              .filter((a) => a.active || (!v.active && a.id === v.axisId))
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {!a.active && '（已停用）'}
                </option>
              ))}
          </select>
        </label>
      </form>
    </StudioModal>
  );
}
export function TemplateDialog({
  initial,
  roleName,
  apply,
  close,
}: {
  initial: TemplateKind;
  roleName: string;
  apply: (v: Strategy) => void;
  close: () => void;
}) {
  const [kind, setKind] = useState(initial),
    [role, setRole] = useState(
      Math.max(
        0,
        roles.findIndex((r) => r.name === roleName),
      ),
    );
  const preview = previewTemplate(kind, role);
  return (
    <StudioModal open title="运营模板预览" closeLabel="关闭" onClose={close}
      footer={<>
        <StudioButton onClick={close}>取消</StudioButton>
        <StudioButton primary onClick={() => apply(preview)}>
          应用到当前账号
        </StudioButton>
      </>}
    >
      <div className="st-dialog">
        <label>
          策划入口
          <select value={kind} onChange={(e) => setKind(e.target.value as TemplateKind)}>
            {Object.entries(templateNames).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {kind === 'matrix' && (
          <label>
            账号分工
            <select value={role} onChange={(e) => setRole(Number(e.target.value))}>
              {roles.map((r, i) => (
                <option key={r.name} value={i}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="st-template-preview">
          <strong>{templateNames[kind]}</strong>
          <small>
            {kind === 'medical'
              ? '《公众号起号定位与前10篇内容规划》'
              : kind === 'matrix'
                ? '《五账号运营总览》及内容分配规则'
                : '空白策略'}{' '}
            · {preview.source.version}
          </small>
          {kind === 'custom' ? (
            <p>清空定位字段，已有主轴和栏目保留为停用记录。</p>
          ) : (
            <>
              <dl>
                {[
                  ['一句话定位', preview.position],
                  ['目标读者', preview.readers],
                  ['账号人设', preview.persona],
                  ['核心价值', preview.value],
                  ['差异化优势', preview.advantage],
                  ['写作基调', preview.tone],
                  ['内容边界', preview.boundaries],
                  ['运营目标', preview.goals],
                ]
                  .filter((pair) => pair[1])
                  .map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
              </dl>
              {kind === 'medical' ? (
                <>
                  <p>{preview.axes.map((a) => a.name + ' ' + a.percent + '%').join(' · ')}</p>
                  <ul>
                    {preview.columns.map((c) => (
                      <li key={c.id}>
                        {c.name} · {c.direction} → {preview.axes.find((a) => a.id === c.axisId)?.name}
                      </li>
                    ))}
                  </ul>
                  <small>栏目归属是可调整的产品映射。项目资质、收费和疗效等须另行核验。</small>
                </>
              ) : (
                <p>仅复制所选分工的四项定位字段，保留当前账号的主轴和栏目。</p>
              )}
            </>
          )}
        </div>
      </div>
    </StudioModal>
  );
}
