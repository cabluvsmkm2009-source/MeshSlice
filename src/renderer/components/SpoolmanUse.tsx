import { useState } from 'react';
import { useStore } from '../store';

/** Asks how much filament was used, then takes it off the linked Spoolman spool. */
export function SpoolmanUse() {
  const spoolmanUse = useStore((s) => s.spoolmanUse);
  const [text, setText] = useState<string | null>(null);

  if (text === null) {
    return (
      <button className="btn small" onClick={() => setText('')} title="Subtract filament you used from the linked Spoolman spool">
        Use filament…
      </button>
    );
  }
  const grams = Number(text.trim().replace(',', '.'));
  const ok = Number.isFinite(grams) && grams > 0;
  return (
    <form
      className="spoolman-use"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        setText(null);
        void spoolmanUse(grams);
      }}
    >
      <label className="print-price">
        <span className="muted small">Grams used</span>
        {/* biome-ignore lint/a11y/noAutofocus: the user just asked for this box. */}
        <input type="text" inputMode="decimal" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button className="btn small" type="submit" disabled={!ok}>
        Subtract
      </button>
      <button className="btn small" type="button" onClick={() => setText(null)}>
        Cancel
      </button>
    </form>
  );
}
