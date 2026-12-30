import { useStore } from '../../store';
import {
  INFILL_PATTERNS,
  PRINT_SEQUENCES,
  SUPPORT_INTERFACE_PATTERNS,
  SUPPORT_PLACEMENTS,
  SUPPORT_STYLES,
  WALL_GENERATORS,
  type InfillPattern,
  type LayerHeightBand,
  type SeamPosition,
  type WallOrder,
} from '../../../core/types';
import { Check, Group, Num, Select } from './controls';
import { OrcaExtras } from './OrcaExtras';

const SEAMS: { id: SeamPosition; label: string }[] = [
  { id: 'aligned', label: 'Aligned' },
  { id: 'nearest', label: 'Nearest' },
  { id: 'random', label: 'Random' },
];
const WALL_ORDERS: { id: WallOrder; label: string }[] = [
  { id: 'inner-first', label: 'Inner first' },
  { id: 'outer-first', label: 'Outer first' },
];

function LayerBands() {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const put = (i: number, patch: Partial<LayerHeightBand>) =>
    set({ layerHeightBands: s.layerHeightBands.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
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
          <Num label="From Z" value={b.fromZ} min={0} max={s.bedZ} step={0.5} unit="mm" onChange={(v) => put(i, { fromZ: v })} />
          <Num label="To Z" value={b.toZ} min={0} max={s.bedZ} step={0.5} unit="mm" onChange={(v) => put(i, { toZ: v })} />
          <Num
            label="Band layer height"
            value={b.layerHeight}
            min={0.04}
            max={Math.max(0.04, s.layerHeight)}
            step={0.01}
            unit="mm"
            onChange={(v) => put(i, { layerHeight: v })}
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
    </>
  );
}

export function QualityGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const paintedFuzzy = useStore((st) => st.objects.some((o) => (o.fuzzyPaint?.length ?? 0) > 0));
  return (
    <Group title="Quality" active={active}>
      <Num label="First layer height" k="firstLayerHeight" min={0.08} max={1} step={0.01} unit="mm" />
      <Num label="Line width" k="lineWidth" min={0.2} max={1.5} step={0.01} unit="mm" />
      <Check label="Adaptive layers" k="adaptiveLayers" />
      {s.adaptiveLayers && (
        <Num label="Min layer height" k="minLayerHeight" min={0.04} max={Math.max(0.04, s.layerHeight)} step={0.01} unit="mm" />
      )}
      <Check label="Variable layer height" k="variableLayerHeight" />
      {s.variableLayerHeight && <LayerBands />}
      <Select label="Seam" k="seamPosition" value={s.seamPosition} options={SEAMS} />
      <Check label="Scarf seam" k="scarfSeam" />
      {s.scarfSeam && <Num label="Scarf length" k="scarfLength" min={0} max={50} step={0.5} unit="mm" />}
      <Check label="Precise walls" k="preciseWalls" />
      <Check label="Polyhole correction" k="polyholeCorrection" />
      {s.polyholeCorrection && <Num label="Hole expansion" k="polyholeCompensation" min={0} max={1} step={0.01} unit="mm" />}
      <Check label="Monotonic top surface" k="monotonicTop" />
      <Check label="Ironing" k="ironing" />
      {s.ironing && (
        <>
          <Num label="Ironing flow" k="ironingFlow" min={0} max={100} step={5} unit="%" />
          <Num label="Ironing speed" k="ironingSpeed" min={5} max={600} step={5} unit="mm/s" />
          <Num label="Ironing spacing" k="ironingSpacing" min={0.02} max={1} step={0.02} unit="mm" />
        </>
      )}
      <Check label="Fuzzy skin" k="fuzzySkin" />
      {(s.fuzzySkin || paintedFuzzy) && (
        <>
          <Num label="Fuzzy thickness" k="fuzzySkinThickness" min={0.01} max={5} step={0.05} unit="mm" />
          <Num label="Fuzzy point distance" k="fuzzySkinPointDist" min={0.1} max={10} step={0.1} unit="mm" />
        </>
      )}
      <OrcaExtras part="quality" />
    </Group>
  );
}

export function StrengthGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  return (
    <Group title="Strength" active={active}>
      <Num label="Wall loops" k="perimeters" min={0} max={12} step={1} />
      <Num label="Top layers" k="topLayers" min={0} max={30} step={1} />
      <Num label="Bottom layers" k="bottomLayers" min={0} max={30} step={1} />
      <Select<InfillPattern>
        label="Infill pattern"
        k="infillPattern"
        value={s.infillPattern}
        options={INFILL_PATTERNS.map((p) => ({ id: p.id, label: p.label }))}
      />
      <Select label="Wall order" k="wallOrder" value={s.wallOrder} options={WALL_ORDERS} />
      <Select label="Wall generator" k="wallGenerator" value={s.wallGenerator} options={WALL_GENERATORS} />
      <Check label="Fill thin gaps" k="gapFill" />
      <OrcaExtras part="strength" />
    </Group>
  );
}

export function SupportGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  return (
    <Group title="Support and adhesion" active={active}>
      {!s.support && <p className="muted small">Supports are off. Turn them on above to print them.</p>}
      <Select label="Support style" k="supportStyle" value={s.supportStyle} options={SUPPORT_STYLES} />
      <Num label="Overhang angle" k="supportOverhangAngle" min={5} max={85} step={5} unit="°" />
      <Select label="Support placement" k="supportPlacement" value={s.supportPlacement} options={SUPPORT_PLACEMENTS} />
      <Num label="Support density" k="supportDensity" min={5} max={100} step={5} unit="%" />
      <Num label="Support wall gap" k="supportGap" min={0} max={5} step={0.1} unit="mm" />
      <Num label="Support top layers" k="supportInterfaceLayers" min={0} max={10} step={1} />
      <Select
        label="Support top pattern"
        k="supportInterfacePattern"
        value={s.supportInterfacePattern}
        options={SUPPORT_INTERFACE_PATTERNS}
      />
      {s.adhesion === 'skirt' && (
        <>
          <Num label="Skirt loops" k="skirtLoops" min={0} max={10} step={1} />
          <Num label="Skirt gap" k="skirtDistance" min={0.5} max={40} step={0.5} unit="mm" />
        </>
      )}
      {s.adhesion === 'brim' && <Num label="Brim width" k="brimWidth" min={0} max={30} step={0.5} unit="mm" />}
      <Check label="Raft" k="raft" />
      {s.raft && (
        <>
          <Num label="Raft layers" k="raftLayers" min={2} max={10} step={1} />
          <Num label="Raft expansion" k="raftExpansion" min={0} max={20} step={0.5} unit="mm" />
        </>
      )}
      <OrcaExtras part="support" />
    </Group>
  );
}

export function SpeedGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  return (
    <Group title="Speed" active={active}>
      <Num label="Wall speed" k="wallSpeed" min={5} max={600} step={5} unit="mm/s" />
      <Num label="Infill speed" k="infillSpeed" min={5} max={600} step={5} unit="mm/s" />
      <Num label="Solid layer speed" k="solidSpeed" min={5} max={600} step={5} unit="mm/s" />
      <Num label="First layer speed" k="firstLayerSpeed" min={5} max={200} step={5} unit="mm/s" />
      <Num label="Travel speed" k="travelSpeed" min={20} max={1000} step={10} unit="mm/s" />
      <Num label="Bridge speed" k="bridgeSpeed" min={5} max={600} step={5} unit="mm/s" />
      <Num label="Overhang speed" k="overhangSpeed" min={5} max={600} step={5} unit="mm/s" />
      <Num label="Gap fill speed" k="gapFillSpeed" min={5} max={600} step={5} unit="mm/s" />
      <Num label="Support speed" k="supportSpeed" min={5} max={300} step={5} unit="mm/s" />
      <Num label="Support top speed" k="supportInterfaceSpeed" min={5} max={600} step={5} unit="mm/s" />
      <Num label="Skirt speed" k="skirtSpeed" min={5} max={300} step={5} unit="mm/s" />
      <Num label="Brim speed" k="brimSpeed" min={5} max={300} step={5} unit="mm/s" />
      <Num label="Acceleration" k="acceleration" min={100} max={20000} step={100} unit="mm/s²" />
      <Num label="Max flow" k="maxVolumetricSpeed" min={0} max={200} step={0.5} unit="mm³/s" />
      <Check label="Retraction" k="retract" />
      {s.retract && (
        <>
          <Num label="Retract length" k="retractLength" min={0} max={10} step={0.1} unit="mm" />
          <Num label="Retract speed" k="retractSpeed" min={5} max={120} step={5} unit="mm/s" />
          <Num label="Min travel" k="retractMinTravel" min={0.2} max={20} step={0.2} unit="mm" />
          <Num label="Z-hop" k="zHop" min={0} max={2} step={0.05} unit="mm" />
          <Check label="Wipe on retract" k="wipeOnRetract" />
        </>
      )}
      <Check label="Wipe before travel" k="wipeBeforeTravel" />
      {(s.wipeBeforeTravel || s.wipeOnRetract) && <Num label="Wipe distance" k="wipeDistance" min={0} max={10} step={0.5} unit="mm" />}
      <OrcaExtras part="speed" />
    </Group>
  );
}

export function TemperatureGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  return (
    <Group title="Temperature" active={active}>
      <Num label="Nozzle temperature" k="nozzleTemp" min={0} max={400} step={5} unit="°C" />
      <Num label="Bed temperature" k="bedTemp" min={0} max={150} step={5} unit="°C" />
      <Num label="Flow" k="flow" min={50} max={150} step={1} unit="%" />
      <Num label="Fan" k="fanPercent" min={0} max={100} step={5} unit="%" />
      <Num label="Fan from layer" k="fanFromLayer" min={0} max={20} step={1} />
      <Num label="Pressure advance" k="pressureAdvance" min={0} max={2} step={0.01} unit="mm" />
      <Num label="Temperature tower step" k="layerTempStep" min={-20} max={20} step={5} unit="°C" />
      {s.layerTempStep !== 0 && <Num label="Tower step height" k="layerTempStepHeight" min={1} max={100} step={1} unit="mm" />}
      <OrcaExtras part="temperature" />
    </Group>
  );
}

type ToolKey = 'extruderTemps' | 'extruderFlows' | 'extruderRetractions';

/** Settings that only matter with several colors: one tool for each color. */
export function ColorSettings() {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  const tools = useStore((st) => {
    const colors = new Set<string>();
    for (const o of st.objects) {
      if (st.settings.objectColors || (o.paint?.length ?? 0) > 0) colors.add(o.color.toLowerCase());
      for (const g of o.paint ?? []) colors.add(g.color.toLowerCase());
    }
    return Math.min(
      16,
      Math.max(colors.size, st.settings.extruderTemps.length, st.settings.extruderFlows.length, st.settings.extruderRetractions.length),
    );
  });
  const put = (key: ToolKey, i: number, value: number, fallback: number) => {
    const list = Array.from({ length: Math.max(i + 1, s[key].length) }, (_, j) => s[key][j] ?? fallback);
    list[i] = value;
    set({ [key]: list });
  };
  return (
    <>
      <Check label="Print model colors" k="objectColors" />
      {tools > 1 && (
        <>
          <Check label="Prime tower" k="primeTower" />
          <Num label="Purge length" k="purgeLength" min={0} max={100} step={1} unit="mm" />
          <Check label="Ooze control" k="oozeControl" />
          <div className="band-box">
            <div className="band-head">
              <span>Each extruder</span>
              <button
                className="btn small"
                onClick={() => set({ extruderTemps: [], extruderFlows: [], extruderRetractions: [] })}
                title="Use the main settings for every extruder"
              >
                Reset
              </button>
            </div>
            {Array.from({ length: tools }, (_, i) => (
              <div key={i}>
                <Num
                  label={`T${i} temperature`}
                  value={s.extruderTemps[i] ?? s.nozzleTemp}
                  min={0}
                  max={400}
                  step={5}
                  unit="°C"
                  onChange={(v) => put('extruderTemps', i, v, s.nozzleTemp)}
                />
                <Num
                  label={`T${i} flow`}
                  value={s.extruderFlows[i] ?? s.flow}
                  min={50}
                  max={150}
                  step={1}
                  unit="%"
                  onChange={(v) => put('extruderFlows', i, v, s.flow)}
                />
                <Num
                  label={`T${i} retract`}
                  value={s.extruderRetractions[i] ?? s.retractLength}
                  min={0}
                  max={10}
                  step={0.1}
                  unit="mm"
                  onChange={(v) => put('extruderRetractions', i, v, s.retractLength)}
                />
              </div>
            ))}
          </div>
        </>
      )}
      <Select label="Print sequence" k="printSequence" value={s.printSequence} options={PRINT_SEQUENCES} />
    </>
  );
}
