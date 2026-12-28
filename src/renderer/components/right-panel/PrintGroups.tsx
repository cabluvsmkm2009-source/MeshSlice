import { useStore } from '../../store';
import { INFILL_PATTERNS, type InfillPattern, type SeamPosition, type WallOrder } from '../../../core/types';
import { Check, Group, Num, Select } from './controls';

export function TempGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Temp settings" active={active}>
      <Num label="Nozzle temp" value={s.nozzleTemp} min={0} max={400} step={5} unit="°C" onChange={(v) => set({ nozzleTemp: v })} />
      <Num label="Temp step" value={s.layerTempStep} min={-20} max={20} step={5} unit="°C" onChange={(v) => set({ layerTempStep: v })} />
      {s.layerTempStep !== 0 && (
        <>
          <Num
            label="Temp step height"
            value={s.layerTempStepHeight}
            min={1}
            max={100}
            step={1}
            unit="mm"
            onChange={(v) => set({ layerTempStepHeight: v })}
          />
          <p className="muted small">
            Every step height, measured up from the bed, the nozzle temperature changes by this amount (M109 at the
            start of the layer). Temp step 0 is off. Use it for a temperature tower.
          </p>
        </>
      )}
      <Num label="Bed temp" value={s.bedTemp} min={0} max={150} step={5} unit="°C" onChange={(v) => set({ bedTemp: v })} />
      <Num label="Flow" value={s.flow} min={50} max={150} step={1} unit="%" onChange={(v) => set({ flow: v })} />
    </Group>
  );
}

export function QualityGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Quality" active={active}>
      <Num label="Layer height" value={s.layerHeight} min={0.04} max={1} step={0.01} unit="mm" onChange={(v) => set({ layerHeight: v })} />
      <Num label="First layer" value={s.firstLayerHeight} min={0.08} max={1} step={0.01} unit="mm" onChange={(v) => set({ firstLayerHeight: v })} />
      <Check label="Adaptive layers" value={s.adaptiveLayers} onChange={(v) => set({ adaptiveLayers: v })} />
      {s.adaptiveLayers && (
        <>
          <Num
            label="Min layer height"
            value={s.minLayerHeight}
            min={0.04}
            max={Math.max(0.04, s.layerHeight)}
            step={0.01}
            unit="mm"
            onChange={(v) => set({ minLayerHeight: v })}
          />
          <p className="muted small">
            Adaptive layers print thinner layers on slopes and curves, down to the min layer height. Straight walls
            print at the layer height. Built-in engine only.
          </p>
        </>
      )}
      <Check label="Variable layer height" value={s.variableLayerHeight} onChange={(v) => set({ variableLayerHeight: v })} />
      {s.variableLayerHeight && (
        <>
          {s.layerHeightBands.map((b, i) => (
            <div className="band-box" key={i}>
              <div className="band-head">
                <span>Band {i + 1}</span>
                <button
                  className="btn small"
                  onClick={() => set({ layerHeightBands: s.layerHeightBands.filter((_, j) => j !== i) })}
                  title="Remove this band"
                >
                  Remove
                </button>
              </div>
              <Num
                label="From Z"
                value={b.fromZ}
                min={0}
                max={s.bedZ}
                step={0.5}
                unit="mm"
                onChange={(v) =>
                  set({ layerHeightBands: s.layerHeightBands.map((x, j) => (j === i ? { ...x, fromZ: v } : x)) })
                }
              />
              <Num
                label="To Z"
                value={b.toZ}
                min={0}
                max={s.bedZ}
                step={0.5}
                unit="mm"
                onChange={(v) =>
                  set({ layerHeightBands: s.layerHeightBands.map((x, j) => (j === i ? { ...x, toZ: v } : x)) })
                }
              />
              <Num
                label="Layer height"
                value={b.layerHeight}
                min={0.04}
                max={Math.max(0.04, s.layerHeight)}
                step={0.01}
                unit="mm"
                onChange={(v) =>
                  set({ layerHeightBands: s.layerHeightBands.map((x, j) => (j === i ? { ...x, layerHeight: v } : x)) })
                }
              />
            </div>
          ))}
          <button
            className="btn wide subtle"
            onClick={() =>
              set({
                layerHeightBands: [
                  ...s.layerHeightBands,
                  { fromZ: 0, toZ: 10, layerHeight: Math.min(s.layerHeight, Math.max(0.04, s.minLayerHeight)) },
                ],
              })
            }
            title="Add a height band with its own layer height"
          >
            Add height band
          </button>
          <p className="muted small">
            Bands are heights above the bed. Inside a band the layer prints at its layer height; outside it uses the
            normal layer height. Adaptive layers stay on top of bands. Built-in engine only.
          </p>
        </>
      )}
      <Num label="Line width" value={s.lineWidth} min={0.2} max={1.5} step={0.01} unit="mm" onChange={(v) => set({ lineWidth: v })} />
    </Group>
  );
}

export function WallsGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Walls and solid layers" active={active}>
      <Num label="Wall loops" value={s.perimeters} min={0} max={12} step={1} onChange={(v) => set({ perimeters: v })} />
      <Num label="Top layers" value={s.topLayers} min={0} max={30} step={1} onChange={(v) => set({ topLayers: v })} />
      <Num label="Bottom layers" value={s.bottomLayers} min={0} max={30} step={1} onChange={(v) => set({ bottomLayers: v })} />
      <Select<WallOrder>
        label="Wall order"
        value={s.wallOrder}
        options={[
          { id: 'inner-first', label: 'Inner first' },
          { id: 'outer-first', label: 'Outer first' },
        ]}
        onChange={(v) => set({ wallOrder: v })}
      />
      <Select<SeamPosition>
        label="Seam"
        value={s.seamPosition}
        options={[
          { id: 'aligned', label: 'Aligned' },
          { id: 'nearest', label: 'Nearest' },
          { id: 'random', label: 'Random' },
        ]}
        onChange={(v) => set({ seamPosition: v })}
      />
      <Check label="Fill thin gaps" value={s.gapFill} onChange={(v) => set({ gapFill: v })} />
      <Check label="Monotonic top surface" value={s.monotonicTop} onChange={(v) => set({ monotonicTop: v })} />
      <Check label="Ironing" value={s.ironing} onChange={(v) => set({ ironing: v })} />
      <Num label="Ironing flow" value={s.ironingFlow} min={0} max={100} step={5} unit="%" onChange={(v) => set({ ironingFlow: v })} />
      <Num label="Ironing speed" value={s.ironingSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ ironingSpeed: v })} />
      <Num label="Ironing spacing" value={s.ironingSpacing} min={0.02} max={1} step={0.02} unit="mm" onChange={(v) => set({ ironingSpacing: v })} />
      <p className="muted small">
        Gap fill puts dense single lines in narrow walls where normal infill leaves holes. Monotonic top surface prints the top solid lines in one
        direction and in scan order, so the nozzle does not go back over them. Ironing prints slow, low-flow lines over the top solid
        layers to make the top surface smooth.
      </p>
    </Group>
  );
}

export function InfillGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Infill" active={active}>
      <Num label="Density" value={s.infillDensity} min={0} max={100} step={5} unit="%" onChange={(v) => set({ infillDensity: v })} />
      <Select<InfillPattern>
        label="Pattern"
        value={s.infillPattern}
        options={INFILL_PATTERNS.map((p) => ({ id: p.id, label: p.label }))}
        onChange={(v) => set({ infillPattern: v })}
      />
      <p className="muted small">{INFILL_PATTERNS.find((p) => p.id === s.infillPattern)?.hint}</p>
    </Group>
  );
}
