import { useState } from 'react';
import type { SolidMode } from '../../../core/cadPart';
import { cadIsCurrent } from '../../cad-objects';
import { useStore } from '../../store';
import { ModeButtons } from './CadSectionParts';

export function CombineParts() {
  const objects = useStore((s) => s.objects);
  const selectedId = useStore((s) => s.selectedId);
  const add = useStore((s) => s.addCadStep);
  const [other, setOther] = useState('');
  const [mode, setMode] = useState<SolidMode>('add');
  const [keep, setKeep] = useState(false);
  const choices = objects.filter((o) => o.id !== selectedId && !o.blocker && o.visible && cadIsCurrent(o));
  const chosen = choices.find((o) => o.id === other) ?? choices[0];
  return (
    <details className="cad-more">
      <summary className="field-label">Join or cut with another part</summary>
      {!chosen ? (
        <p className="muted small">There is no other CAD part on the plate. Make or import one and move it to where it should go.</p>
      ) : (
        <>
          <label className="field">
            <span className="field-label">Other part</span>
            <select value={chosen.id} onChange={(e) => setOther(e.target.value)}>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <ModeButtons mode={mode} onChange={setMode} />
          <label className="check-row">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            <span>Keep the other part on the plate too</span>
          </label>
          <button type="button" className="btn wide" onClick={() => void add({ kind: 'combine', mode, otherId: chosen.id, keep })}>
            {mode === 'add'
              ? `Join with ${chosen.name}`
              : mode === 'cut'
                ? `Cut ${chosen.name} out`
                : `Keep the overlap with ${chosen.name}`}
          </button>
        </>
      )}
    </details>
  );
}
