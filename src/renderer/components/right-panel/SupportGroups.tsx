import { useStore, worldDims } from '../../store';
import {
  SUPPORT_INTERFACE_PATTERNS,
  SUPPORT_PLACEMENTS,
  SUPPORT_STYLES,
  type AdhesionType,
  type SupportInterfacePattern,
  type SupportPlacement,
  type SupportStyle,
  type Vec3,
} from '../../../core/types';
import { defaultSupportDensity } from '../../../shared/support';
import { Findable, Check, Group, Num, Select } from './controls';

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
      <Select<SupportStyle> label="Style" value={s.supportStyle} options={SUPPORT_STYLES} onChange={(v) => set({ supportStyle: v })} />
      <Num
        label="Overhang angle"
        value={s.supportOverhangAngle}
        min={5}
        max={85}
        step={5}
        unit="°"
        onChange={(v) => set({ supportOverhangAngle: v })}
      />
      <Select<SupportPlacement>
        label="Placement"
        value={s.supportPlacement}
        options={SUPPORT_PLACEMENTS}
        onChange={(v) => set({ supportPlacement: v })}
      />
      <Num label="Density" value={s.supportDensity} min={5} max={100} step={5} unit="%" onChange={(v) => set({ supportDensity: v })} />
      <Num label="Wall gap" value={s.supportGap} min={0} max={5} step={0.1} unit="mm" onChange={(v) => set({ supportGap: v })} />
      <Num
        label="Top layers"
        value={s.supportInterfaceLayers}
        min={0}
        max={10}
        step={1}
        onChange={(v) => set({ supportInterfaceLayers: v })}
      />
      <Select<SupportInterfacePattern>
        label="Interface pattern"
        value={s.supportInterfacePattern}
        options={SUPPORT_INTERFACE_PATTERNS}
        onChange={(v) => set({ supportInterfacePattern: v })}
      />
      <Num label="Speed" value={s.supportSpeed} min={5} max={300} step={5} unit="mm/s" onChange={(v) => set({ supportSpeed: v })} />
      <Check label="Raft" value={s.raft} onChange={(v) => set({ raft: v })} />
      {s.raft && (
        <>
          <Num label="Raft layers" value={s.raftLayers} min={2} max={10} step={1} onChange={(v) => set({ raftLayers: v })} />
          <Num
            label="Raft expansion"
            value={s.raftExpansion}
            min={0}
            max={20}
            step={0.5}
            unit="mm"
            onChange={(v) => set({ raftExpansion: v })}
          />
        </>
      )}
      <p className="muted small">
        Support grows up to overhangs that are flatter than the overhang angle. <strong>Normal</strong> prints one direction per layer;{' '}
        <strong>Grid</strong> prints two crossing directions; <strong>Snug</strong> adds a wall around the support region;{' '}
        <strong>Organic</strong> prints thin round tree branches that merge into trunks; <strong>Tree</strong> adds one outline with a
        coarse branch lattice; <strong>Hybrid</strong> combines tree walls with grid fill. Placement <strong>Build plate only</strong> stops
        support columns standing on the model. Paint the support brushes to enforce or block support on a model. Top layers print with the
        interface pattern (rectilinear, concentric or grid) and sit one layer below the overhang. Raft prints dense base layers under the
        whole plate; it replaces skirt and brim.
      </p>
    </Group>
  );
}

export function AdhesionGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Adhesion" active={active}>
      <Findable name="Skirt or brim">
        <div className="field">
          <div className="seg">
            {ADHESION.map((a) => (
              <button key={a.id} className={`seg-btn ${s.adhesion === a.id ? 'active' : ''}`} onClick={() => set({ adhesion: a.id })}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      </Findable>
      {s.adhesion === 'skirt' && (
        <>
          <Num label="Skirt loops" value={s.skirtLoops} min={0} max={10} step={1} onChange={(v) => set({ skirtLoops: v })} />
          <Num
            label="Skirt gap"
            value={s.skirtDistance}
            min={0.5}
            max={40}
            step={0.5}
            unit="mm"
            onChange={(v) => set({ skirtDistance: v })}
          />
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
