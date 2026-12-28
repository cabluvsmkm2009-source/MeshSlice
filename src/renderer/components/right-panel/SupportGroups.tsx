import { useStore, worldDims } from '../../store';
import { SUPPORT_STYLES, type AdhesionType, type SupportStyle, type Vec3 } from '../../../core/types';
import { defaultSupportDensity } from '../../../shared/support';
import { Check, Group, Num, Select } from './controls';

const ADHESION: { id: AdhesionType; label: string }[] = [
  { id: 'skirt', label: 'Skirt' },
  { id: 'brim', label: 'Brim' },
  { id: 'none', label: 'None' },
];

export function SupportGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const objects = useStore((st) => st.objects);
  const selectedIds = useStore((st) => st.selectedIds);

  // Size of the object used for the default support density: the selected object, else the largest visible one.
  const supportDims = (() => {
    const picked = selectedIds.length === 1 ? objects.find((o) => o.id === selectedIds[0]) : undefined;
    const list = picked ? [picked] : objects.filter((o) => o.visible && !o.blocker);
    let best: Vec3 | null = null;
    let bestMax = 0;
    for (const o of list) {
      const d = worldDims(o);
      const m = Math.max(d[0], d[1], d[2]);
      if (m > bestMax) {
        bestMax = m;
        best = d;
      }
    }
    return best;
  })();

  return (
    <Group title="Support" active={active}>
      <Check
        label="Generate support"
        value={s.support}
        onChange={(v) => {
          if (v && !s.support) {
            // Default density from the object: 50% for small parts, 60% for parts 80 mm or larger.
            const auto = s.supportDensity === 15 || s.supportDensity === 50 || s.supportDensity === 60;
            set({ support: true, supportDensity: auto ? defaultSupportDensity(supportDims) : s.supportDensity });
          } else {
            set({ support: v });
          }
        }}
      />
      <Select<SupportStyle>
        label="Style"
        value={s.supportStyle}
        options={SUPPORT_STYLES}
        onChange={(v) => set({ supportStyle: v })}
      />
      <Num label="Overhang angle" value={s.supportOverhangAngle} min={5} max={85} step={5} unit="°" onChange={(v) => set({ supportOverhangAngle: v })} />
      <Num label="Density" value={s.supportDensity} min={5} max={100} step={5} unit="%" onChange={(v) => set({ supportDensity: v })} />
      <Num label="Wall gap" value={s.supportGap} min={0} max={5} step={0.1} unit="mm" onChange={(v) => set({ supportGap: v })} />
      <Num label="Top layers" value={s.supportInterfaceLayers} min={0} max={10} step={1} onChange={(v) => set({ supportInterfaceLayers: v })} />
      <Num label="Speed" value={s.supportSpeed} min={5} max={300} step={5} unit="mm/s" onChange={(v) => set({ supportSpeed: v })} />
      <p className="muted small">
        Support grows from the build plate or from the model top up to overhangs that are flatter than the overhang
        angle. The top layers print solid and sit one layer below the overhang. When you turn support on, Density
        starts at 50%, or 60% for an object 80 mm or larger. <strong>Grid</strong> prints columns under the whole
        overhang. <strong>Tree</strong> prints thin round branches that grow down from the overhang, merge into
        thicker trunks and find a free spot on the bed or the model (built-in engine only).
      </p>
    </Group>
  );
}

export function AdhesionGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Adhesion" active={active}>
      <div className="seg">
        {ADHESION.map((a) => (
          <button
            key={a.id}
            className={`seg-btn ${s.adhesion === a.id ? 'active' : ''}`}
            onClick={() => set({ adhesion: a.id })}
          >
            {a.label}
          </button>
        ))}
      </div>
      {s.adhesion === 'skirt' && (
        <>
          <Num label="Skirt loops" value={s.skirtLoops} min={0} max={10} step={1} onChange={(v) => set({ skirtLoops: v })} />
          <Num label="Skirt gap" value={s.skirtDistance} min={0.5} max={40} step={0.5} unit="mm" onChange={(v) => set({ skirtDistance: v })} />
        </>
      )}
      {s.adhesion === 'brim' && (
        <>
          <Num label="Brim width" value={s.brimWidth} min={0} max={30} step={0.5} unit="mm" onChange={(v) => set({ brimWidth: v })} />
          <p className="muted small">The brim prints flat loops around each object on the first layer for better bed grip.</p>
        </>
      )}
      {s.adhesion === 'none' && <p className="muted small">No skirt or brim is printed.</p>}
    </Group>
  );
}
