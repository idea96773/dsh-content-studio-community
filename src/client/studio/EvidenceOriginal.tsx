import { useEffect, useRef, useState } from 'react';
import type { EvidenceRef } from '@/shared/medical-evidence';
import { StudioButton } from './ui';
import { sourceKey, type useEvidenceLibrary } from './useEvidenceLibrary';

type Directory = ReturnType<typeof useEvidenceLibrary>;
export function EvidenceOriginal({ reference, directory, disabled, rebind, remove }: {
  reference: EvidenceRef; directory: Directory; disabled: boolean; rebind(): void; remove(): void;
}) {
  const source = directory?.originals[sourceKey(reference.id, reference.version)];
  const item = directory?.items.find(item => item.id === reference.id);
  const anchored = source && source.fingerprints[reference.paragraph] === reference.fingerprint;
  return <section className="ev-source" aria-label={'当前引用 v' + reference.version}>
    <div className="ev-row"><b>{item?.title || '来源资料'} · v{reference.version}</b><small>当前引用 · 第 {reference.paragraph} 段</small></div>
    {anchored ? <>
      <p>{source.paragraphs[reference.paragraph-1]}</p>
      <LocatedParagraphs label={'打开原件第 ' + reference.paragraph + ' 段'} paragraphs={source.paragraphs}
        paragraph={reference.paragraph} quote={source.paragraphs[reference.paragraph-1]}/>
    </> : <p className="ev-hint">{!directory ? '正在核实资料权限…' : !source ? '当前无法查阅这个版本，原件与摘录已隐藏。' : '段落指纹不一致，请重新定位。'}</p>}
    {item && (item.latestVersion !== reference.version || item.revision !== reference.revision) &&
      <p className="ev-hint">当前资料为 v{item.latestVersion}，版本或授权记录已变化，请对照后重新定位。</p>}
    <div className="dl-actions">
      {item && <StudioButton disabled={disabled} onClick={rebind}>对照并重新定位</StudioButton>}
      <StudioButton disabled={disabled} onClick={remove}>移除引用</StudioButton>
    </div>
  </section>;
}

export function LocatedParagraphs({ label, paragraphs, paragraph, quote }: {
  label: string; paragraphs: string[]; paragraph: number; quote: string;
}) {
  const [open, setOpen] = useState(false);
  const viewport = useRef<HTMLDivElement>(null), anchor = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open && viewport.current && anchor.current) {
      const panel = viewport.current;
      panel.scrollTop += anchor.current.getBoundingClientRect().top - panel.getBoundingClientRect().top - 16;
    }
  }, [open, paragraph, quote]);
  return <details className="ev-anchor" onToggle={e => setOpen(e.currentTarget.open)}><summary>{label}</summary>
    {open && <div className="ev-context" ref={viewport}>{paragraphs.map((p, i) => {
      const offset = i + 1 === paragraph ? p.indexOf(quote) : -1;
      return <p key={i}><small>§{i+1}　</small>{offset >= 0 && quote
        ? <>{p.slice(0, offset)}<mark ref={anchor}>{quote}</mark>{p.slice(offset + quote.length)}</> : p}</p>;
    })}</div>}</details>;
}
