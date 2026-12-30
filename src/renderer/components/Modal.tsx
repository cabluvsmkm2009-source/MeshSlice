import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from '../icons';
import { EmergencyStop } from './EmergencyStop';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]';

/** Open windows, the top one last. Only the top one listens to the keys. */
const open: object[] = [];

/**
 * A window over the app. Escape closes it, Tab stays inside it, and the focus goes back where it was.
 * While a printer is busy, Emergency stop stays in its title row.
 */
export function Modal(props: {
  title: ReactNode;
  label: string;
  className?: string;
  onClose: () => void;
  /** False while the window must stay open, for example during a download. */
  closable?: boolean;
  /** A click beside the window does not close it. */
  stay?: boolean;
  /** A row between the title and the content, for the sections of a long window. */
  tabs?: ReactNode;
  children: ReactNode;
}) {
  const { title, label, className = '', onClose, closable = true, stay = false, tabs, children } = props;
  const card = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = closable ? onClose : () => {};

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const me = {};
    open.push(me);
    card.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      const el = card.current;
      if (!el || open[open.length - 1] !== me) return;
      if (e.key === 'Escape') {
        close.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const all = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (all.length === 0) return;
      const inside = el.contains(document.activeElement) && document.activeElement !== el;
      const at = all.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (!inside || at === 0 ? all[all.length - 1] : null) : !inside || at === all.length - 1 ? all[0] : null;
      if (next) {
        e.preventDefault();
        next.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      open.splice(open.indexOf(me), 1);
      before?.focus?.();
    };
  }, []);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click beside the window closes it; Escape and the close button do the same.
    <div
      className="modal-overlay"
      role="presentation"
      onMouseDown={(e) => {
        if (!stay && e.target === e.currentTarget) close.current();
      }}
    >
      <div className={`modal-card ${className}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={card}>
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <EmergencyStop />
          <button className="icon-btn" onClick={onClose} disabled={!closable} title="Close" aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        {tabs}
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

/** The sections of a long window as a row of tabs. The arrow keys move between them. */
export function ModalTabs<T extends string>(props: {
  label: string;
  tabs: { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
}) {
  const { label, tabs, value, onChange } = props;
  const row = useRef<HTMLDivElement>(null);
  const step = (by: number) => {
    const at = tabs.findIndex((t) => t.id === value);
    const next = (at + by + tabs.length) % tabs.length;
    onChange(tabs[next].id);
    row.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className="modal-tabs" role="tablist" aria-label={label} ref={row}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          className="modal-tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') step(1);
            if (e.key === 'ArrowLeft') step(-1);
          }}
        >
          {t.label}
          {!!t.count && <span className="count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
