import { useStore } from '../../store';
import { Check, Group, Num } from './controls';

export function SpeedGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Speed" active={active}>
      <Num label="Walls" value={s.wallSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ wallSpeed: v })} />
      <Num label="Infill" value={s.infillSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ infillSpeed: v })} />
      <Num label="Solid" value={s.solidSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ solidSpeed: v })} />
      <Num label="Bridge" value={s.bridgeSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ bridgeSpeed: v })} />
      <Num label="Gap fill" value={s.gapFillSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ gapFillSpeed: v })} />
      <Num label="Skirt" value={s.skirtSpeed} min={5} max={300} step={5} unit="mm/s" onChange={(v) => set({ skirtSpeed: v })} />
      <Num label="Brim" value={s.brimSpeed} min={5} max={300} step={5} unit="mm/s" onChange={(v) => set({ brimSpeed: v })} />
      <Num
        label="Support interface"
        value={s.supportInterfaceSpeed}
        min={5}
        max={600}
        step={5}
        unit="mm/s"
        onChange={(v) => set({ supportInterfaceSpeed: v })}
      />
      <Num label="Overhang" value={s.overhangSpeed} min={5} max={600} step={5} unit="mm/s" onChange={(v) => set({ overhangSpeed: v })} />
      <Num
        label="First layer"
        value={s.firstLayerSpeed}
        min={5}
        max={200}
        step={5}
        unit="mm/s"
        onChange={(v) => set({ firstLayerSpeed: v })}
      />
      <Num label="Travel" value={s.travelSpeed} min={20} max={1000} step={10} unit="mm/s" onChange={(v) => set({ travelSpeed: v })} />
      <Num
        label="Acceleration"
        value={s.acceleration}
        min={100}
        max={20000}
        step={100}
        unit="mm/s²"
        onChange={(v) => set({ acceleration: v })}
      />
      <Num
        label="Max flow"
        value={s.maxVolumetricSpeed}
        min={0}
        max={200}
        step={0.5}
        unit="mm³/s"
        onChange={(v) => set({ maxVolumetricSpeed: v })}
      />
      <Num
        label="Pressure advance"
        value={s.pressureAdvance}
        min={0}
        max={2}
        step={0.01}
        unit="mm"
        onChange={(v) => set({ pressureAdvance: v })}
      />
      <p className="muted small">
        Bridge is the speed for lines over air (no model below: walls, solid, infill and gap fill). Those layers also get full fan. Overhang
        is the outer wall speed on layers with overhang. Skirt and brim also stay at or below the first-layer speed. Acceleration is used
        for the time estimate only and is not written to the G-code, so enter the value your printer uses. An acceleration in the start
        G-code (M204 or SET_VELOCITY_LIMIT) wins. Max flow is how much plastic the hotend can melt: faster lines are slowed to it. 0 = no
        limit. Pressure advance 0 = off. Klipper gets SET_PRESSURE_ADVANCE and Marlin gets M900.
      </p>
    </Group>
  );
}

export function RetractionGroup({ active }: { active: boolean }) {
  const s = useStore((st) => st.settings);
  const set = useStore((st) => st.setSettings);
  return (
    <Group title="Retraction and cooling" active={active}>
      <Check label="Retraction" value={s.retract} onChange={(v) => set({ retract: v })} />
      <Num
        label="Retract length"
        value={s.retractLength}
        min={0}
        max={10}
        step={0.1}
        unit="mm"
        onChange={(v) => set({ retractLength: v })}
      />
      <Num label="Retract speed" value={s.retractSpeed} min={5} max={120} step={5} unit="mm/s" onChange={(v) => set({ retractSpeed: v })} />
      <Num
        label="Min travel"
        value={s.retractMinTravel}
        min={0.2}
        max={20}
        step={0.2}
        unit="mm"
        onChange={(v) => set({ retractMinTravel: v })}
      />
      <Num label="Z-hop" value={s.zHop} min={0} max={2} step={0.05} unit="mm" onChange={(v) => set({ zHop: v })} />
      <Check label="Wipe on retract" value={s.wipeOnRetract} onChange={(v) => set({ wipeOnRetract: v })} />
      <Check label="Wipe before travel" value={s.wipeBeforeTravel} onChange={(v) => set({ wipeBeforeTravel: v })} />
      <Num label="Wipe distance" value={s.wipeDistance} min={0} max={10} step={0.5} unit="mm" onChange={(v) => set({ wipeDistance: v })} />
      <Num label="Fan" value={s.fanPercent} min={0} max={100} step={5} unit="%" onChange={(v) => set({ fanPercent: v })} />
      <Num label="Fan from layer" value={s.fanFromLayer} min={0} max={20} step={1} onChange={(v) => set({ fanFromLayer: v })} />
    </Group>
  );
}
