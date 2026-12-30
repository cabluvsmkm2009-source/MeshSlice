import { useState } from 'react';

/**
 * A number box that lets the user finish typing. A value inside the limits counts at once.
 * A value outside them waits until the user leaves the box or presses Enter, and then goes to the nearest limit.
 */
export function NumberInput(props: {
  id?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  title?: string;
  label?: string;
  onChange: (v: number) => void;
}) {
  const { value, min, max, step, onChange } = props;
  /** The text while the user types; null when the box just shows the value. */
  const [text, setText] = useState<string | null>(null);

  const read = (raw: string): number | null => {
    const v = Number(raw);
    return raw.trim() === '' || !Number.isFinite(v) ? null : v;
  };
  const clamp = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
  const finish = () => {
    const v = text === null ? null : read(text);
    if (v !== null && clamp(v) !== value) onChange(clamp(v));
    setText(null);
  };

  return (
    <input
      id={props.id}
      type="number"
      value={text ?? Math.round(value * 1000) / 1000}
      min={min}
      max={max}
      step={step ?? 1}
      disabled={props.disabled}
      title={props.title}
      aria-label={props.label}
      onChange={(e) => {
        setText(e.target.value);
        const v = read(e.target.value);
        if (v !== null && clamp(v) === v) onChange(v);
      }}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish();
      }}
    />
  );
}
