import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from 'react';
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/Icon';

/** The host portals dialogs to document.body, outside the Studio shell. */
export function StudioModal({ className, footer, ...props }: ComponentProps<typeof Modal>) {
  return (
    <Modal
      {...props}
      className={['cs-dialog', className].filter(Boolean).join(' ')}
      contentClassName="cs-dialog-content"
      footer={footer == null ? undefined : <footer className="cs-dialog-actions">{footer}</footer>}
    />
  );
}

export function StudioButton({
  children,
  primary,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button
      type="button"
      className={[primary ? 'cs-button cs-primary' : 'cs-button', className].filter(Boolean).join(' ')}
      {...props}
    >
      {children}
    </button>
  );
}
export function StudioField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="cs-field">
      <span className="ww-sr-only">{label}</span>
      {children}
    </label>
  );
}
export function Badge({ children }: { children: ReactNode }) {
  return <span className="cs-badge">{children}</span>;
}
export function PlannedDialog({ feature, onClose }: { feature: string; onClose(): void }) {
  return (
    <StudioModal open={!!feature} title={feature} closeLabel="关闭" onClose={onClose}>
      <p>
        <Badge>规划中</Badge>　{feature}将在后续阶段开放。
      </p>
    </StudioModal>
  );
}
export function Card({
  title,
  aside,
  children,
  id,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="cs-card" id={id} tabIndex={id ? -1 : undefined} aria-label={title}>
      <header>
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}
export function Metric({ label, value, note }: { label: string; value: string | number; note: string }) {
  return (
    <div className="cs-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}
export function Empty({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="cs-empty">
      <Icon name={icon} size={20} />
      <span>{children}</span>
    </div>
  );
}
export function ListRow({
  title,
  time,
  status,
  onOpen,
}: {
  title: string;
  time?: string;
  status: string;
  onOpen(): void;
}) {
  return (
    <button type="button" className="cs-row" onClick={onOpen}>
      {time && <time>{time}</time>}
      <strong>{title}</strong>
      <Badge>{status}</Badge>
    </button>
  );
}
