import { useEffect, useState } from 'react';
import { ToolIcon, type ToolIconName } from '../../tool-icons';
import type { MenuGroupId } from './constants';

/** One icon tile of the Edit menu: click to run the action or open its settings. */
export function ActionTile(props: {
  icon: ToolIconName;
  label: string;
  title: string;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`tool-tile ${props.active ? 'active' : ''}`}
      aria-pressed={props.active === undefined ? undefined : props.active}
      disabled={props.disabled}
      onClick={props.onClick}
      title={props.title}
    >
      <span className="tool-tile-icon">
        <ToolIcon name={props.icon} />
      </span>
      <span className="tool-tile-label">{props.label}</span>
    </button>
  );
}

export const AXES = ['X', 'Y', 'Z'] as const;

const fmtNum = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
};

/** Number input that lets the user type freely and sends each valid number. */
export function NumField(props: {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  title?: string;
  onChange: (v: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(fmtNum(props.value));
  useEffect(() => {
    if (!focused) setText(fmtNum(props.value));
  }, [props.value, focused]);
  const commit = (raw: string) => {
    setText(raw);
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v)) return;
    let next = v;
    if (props.min !== undefined) next = Math.max(props.min, next);
    if (props.max !== undefined) next = Math.min(props.max, next);
    props.onChange(next);
  };
  const input = (
    <span className="field-input">
      <input
        type="number"
        value={text}
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        disabled={props.disabled}
        title={props.title}
        onFocus={() => {
          setFocused(true);
          setText(fmtNum(props.value));
        }}
        onChange={(e) => commit(e.target.value)}
        onBlur={() => {
          setFocused(false);
          setText(fmtNum(props.value));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </span>
  );
  if (!props.label) return input;
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the input is in the variable.
    <label className="field">
      <span className="field-label">{props.label}</span>
      {input}
    </label>
  );
}

/** Simple icons for the three left menu group tiles. */
export function MenuGroupIcon({ id }: { id: MenuGroupId }) {
  if (id === 'scene') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
        <path d="M12 12l8-4.5" />
        <path d="M12 12v9" />
        <path d="M12 12L4 7.5" />
      </svg>
    );
  }
  if (id === 'cad') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 20L20 4" />
        <path d="M4 13v7h7" />
        <circle cx="15.5" cy="8.5" r="2.5" />
      </svg>
    );
  }
  if (id === 'add') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <path d="M12 8v8" />
        <path d="M8 12h8" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 7h10" />
      <circle cx="17" cy="7" r="2.5" />
      <path d="M20 17H10" />
      <circle cx="7" cy="17" r="2.5" />
    </svg>
  );
}
