import { MAX_COPIES, type PartAxis, type SolidMode } from '../../../core/cadPart';
import { MODES, type PatternValues } from './cad-section-shared';
import { NumField } from './controls';

export function ModeButtons({ mode, onChange }: { mode: SolidMode; onChange: (mode: SolidMode) => void }) {
  return (
    <div className="seg compact">
      {MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          className={`seg-btn ${mode === m.id ? 'active' : ''}`}
          aria-pressed={mode === m.id}
          onClick={() => onChange(m.id)}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

export function PatternFields({ value, onChange }: { value: PatternValues; onChange: (p: Partial<PatternValues>) => void }) {
  return (
    <>
      <div className="seg compact">
        {(['row', 'circle'] as const).map((how) => (
          <button
            key={how}
            type="button"
            className={`seg-btn ${value.how === how ? 'active' : ''}`}
            aria-pressed={value.how === how}
            onClick={() => onChange({ how })}
          >
            {how === 'row' ? 'In a row' : 'In a circle'}
          </button>
        ))}
      </div>
      <label className="field">
        <span className="field-label">{value.how === 'row' ? 'Along' : 'Around'}</span>
        <select value={value.axis} onChange={(e) => onChange({ axis: e.target.value as PartAxis })}>
          <option value="X">X (across)</option>
          <option value="Y">Y (back)</option>
          <option value="Z">Z (up)</option>
        </select>
      </label>
      <NumField
        label="How many"
        value={value.count}
        min={2}
        max={MAX_COPIES}
        step={1}
        onChange={(v) => onChange({ count: Math.round(v) })}
      />
      {value.how === 'row' ? (
        <NumField label="Distance (mm)" value={value.spacing} step={1} onChange={(spacing) => onChange({ spacing })} />
      ) : (
        <NumField label="Angle (°)" value={value.angle} min={-360} max={360} step={15} onChange={(angle) => onChange({ angle })} />
      )}
    </>
  );
}
