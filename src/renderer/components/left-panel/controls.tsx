import { NumberInput } from '../NumberInput';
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

/** A number box with its label. */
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
  const input = (
    <span className="field-input">
      <NumberInput
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step}
        disabled={props.disabled}
        title={props.title}
        onChange={props.onChange}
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

/** Simple icons for the left panel group tiles. */
export function MenuGroupIcon({ id }: { id: MenuGroupId }) {
  if (id === 'arrange') {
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
        <path d="M12 3v18M3 12h18" />
        <path d="M9.5 5.5L12 3l2.5 2.5M9.5 18.5L12 21l2.5-2.5M5.5 9.5L3 12l2.5 2.5M18.5 9.5L21 12l-2.5 2.5" />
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
