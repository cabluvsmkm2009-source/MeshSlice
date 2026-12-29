import { useState } from 'react';
import { useStore, worldDims } from '../../store';
import { beamAnalysis, SIMULATION_MATERIALS, type BeamResult, type SimulationMaterial } from '../../../core/engineering';
import { NumField } from './controls';

export function AssemblySection() {
  const objects = useStore((s) => s.objects.filter((o) => !o.blocker));
  const joints = useStore((s) => s.joints);
  const addJoint = useStore((s) => s.addJoint);
  const removeJoint = useStore((s) => s.removeJoint);
  const solveJoints = useStore((s) => s.solveJoints);
  const [kind, setKind] = useState<'fixed' | 'distance' | 'angle'>('distance');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [value, setValue] = useState(30);
  const nameOf = (id: string) => objects.find((o) => o.id === id)?.name ?? id;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Assembly joints</h3>
      </div>
      <label className="field">
        <span className="field-label">Joint kind</span>
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="fixed">Fixed (keep offset)</option>
          <option value="distance">Distance</option>
          <option value="angle">Angle around Z</option>
        </select>
      </label>
      <label className="field">
        <span className="field-label">Anchor (A)</span>
        <select value={a} onChange={(e) => setA(e.target.value)}>
          <option value="">Pick a model</option>
          {objects.map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Driven (B)</span>
        <select value={b} onChange={(e) => setB(e.target.value)}>
          <option value="">Pick a model</option>
          {objects.map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))}
        </select>
      </label>
      {kind !== 'fixed' && (
        <NumField
          label={kind === 'distance' ? 'Distance (mm)' : 'Angle (°)'}
          value={value}
          min={kind === 'distance' ? 0.1 : -360}
          max={kind === 'distance' ? 10000 : 360}
          step={kind === 'distance' ? 1 : 5}
          onChange={setValue}
        />
      )}
      <div className="row-actions">
        <button type="button" className="btn primary" onClick={() => addJoint(kind, a, b, value)}>Add joint</button>
        <button type="button" className="btn" disabled={joints.length === 0} onClick={solveJoints}>Solve joints</button>
      </div>
      {joints.map((j) => (
        <div className="inline-op" key={j.id}>
          <span className="row-label">
            {j.kind === 'fixed' ? `Fixed ${nameOf(j.a)} → ${nameOf(j.b)}` : j.kind === 'distance' ? `Distance ${j.value} mm: ${nameOf(j.a)} → ${nameOf(j.b)}` : `Angle ${j.value}°: ${nameOf(j.a)} → ${nameOf(j.b)}`}
          </span>
          <button type="button" className="btn" onClick={() => removeJoint(j.id)}>Remove</button>
        </div>
      ))}
      <p className="muted small">A joint moves B from A. Fixed keeps the offset B had when the joint was made. Distance keeps the center spacing. Angle turns B around Z. Solve again after you move the anchor.</p>
    </section>
  );
}

export function ConfigsSection() {
  const configurations = useStore((s) => s.configurations);
  const captureConfig = useStore((s) => s.captureConfig);
  const applyConfig = useStore((s) => s.applyConfig);
  const removeConfig = useStore((s) => s.removeConfig);
  const [name, setName] = useState('');
  return (
    <section className="section">
      <div className="section-head">
        <h3>Configurations</h3>
      </div>
      <label className="field">
        <span className="field-label">New configuration</span>
        <input value={name} placeholder="Config name" onChange={(e) => setName(e.target.value)} />
      </label>
      <button
        type="button"
        className="btn wide primary"
        onClick={() => {
          captureConfig(name);
          setName('');
        }}
        title="Save the position, rotation, size, color and visibility of every model on this plate"
      >
        Save configuration
      </button>
      {configurations.map((c) => (
        <div className="inline-op" key={c.id}>
          <span className="row-label">{c.name} ({c.objects.length} models)</span>
          <button type="button" className="btn" onClick={() => applyConfig(c.id)}>Apply</button>
          <button type="button" className="btn" onClick={() => removeConfig(c.id)}>Remove</button>
        </div>
      ))}
      <p className="muted small">A configuration saves the pose, size, color and visibility of the models on the current plate. Apply it to switch an assembly between layouts in one click.</p>
    </section>
  );
}

export function DrawingSection() {
  const exportDrawingSvg = useStore((s) => s.exportDrawingSvg);
  const exportModelStep = useStore((s) => s.exportModelStep);
  const exportCamGcode = useStore((s) => s.exportCamGcode);
  const [toolDiameter, setToolDiameter] = useState(3);
  const [stepdown, setStepdown] = useState(1);
  const [feed, setFeed] = useState(600);
  const [plunge, setPlunge] = useState(180);
  return (
    <section className="section">
      <div className="section-head">
        <h3>Drawing, STEP and CAM</h3>
      </div>
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => void exportDrawingSvg()} title="Save a top, front and right view with overall dimensions as SVG">
          Export drawing SVG
        </button>
        <button type="button" className="btn" onClick={() => void exportModelStep()} title="Save the chosen models as STEP AP214 faceted B-rep solids">
          Export STEP
        </button>
      </div>
      <p className="muted small">The drawing has top, front and right views with overall width, depth and height. STEP writes one planar face per triangle in a valid AP214 B-rep solid.</p>
      <div className="field-label">CAM 2.5D contour</div>
      <NumField label="Tool diameter (mm)" value={toolDiameter} min={0.1} step={0.5} onChange={setToolDiameter} />
      <NumField label="Stepdown (mm)" value={stepdown} min={0.1} step={0.25} onChange={setStepdown} />
      <NumField label="Feed (mm/min)" value={feed} min={10} step={50} onChange={setFeed} />
      <NumField label="Plunge (mm/min)" value={plunge} min={10} step={20} onChange={setPlunge} />
      <button
        type="button"
        className="btn wide primary"
        onClick={() => void exportCamGcode({ toolDiameter, stepdown, feed, plunge, safeZ: 10 })}
        title="Save a contour toolpath with one pass per stepdown as G-code"
      >
        Export CAM G-code
      </button>
      <p className="muted small">CAM slices the chosen models at each depth and writes a G21/G90 contour path. The tool follows the outline centerline; set cutter radius compensation in your machine if it needs it.</p>
    </section>
  );
}

export function SimulationSection() {
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const [material, setMaterial] = useState<SimulationMaterial>('pla');
  const [length, setLength] = useState(60);
  const [width, setWidth] = useState(20);
  const [height, setHeight] = useState(10);
  const [load, setLoad] = useState(50);
  const [result, setResult] = useState<BeamResult | null>(null);
  return (
    <section className="section">
      <div className="section-head">
        <h3>Simulation (beam check)</h3>
      </div>
      <label className="field">
        <span className="field-label">Material</span>
        <select value={material} onChange={(e) => setMaterial(e.target.value as SimulationMaterial)}>
          {(Object.keys(SIMULATION_MATERIALS) as SimulationMaterial[]).map((m) => (
            <option key={m} value={m}>{SIMULATION_MATERIALS[m].label}</option>
          ))}
        </select>
      </label>
      <NumField label="Length (mm)" value={length} min={0.1} step={1} onChange={setLength} />
      <NumField label="Width (mm)" value={width} min={0.1} step={1} onChange={setWidth} />
      <NumField label="Height (mm)" value={height} min={0.1} step={1} onChange={setHeight} />
      <NumField label="Tip load (N)" value={load} min={0} step={1} onChange={setLoad} />
      <div className="row-actions">
        <button
          type="button"
          className="btn"
          disabled={!selected}
          onClick={() => {
            if (!selected) return;
            const d = worldDims(selected);
            setLength(Math.max(1, Math.round(d[0])));
            setWidth(Math.max(1, Math.round(d[1])));
            setHeight(Math.max(1, Math.round(d[2])));
          }}
          title="Copy the world size of the selected model into the beam fields"
        >
          Use selected size
        </button>
        <button type="button" className="btn primary" onClick={() => setResult(beamAnalysis({ lengthMm: length, widthMm: width, heightMm: height, loadN: load, material }))}>
          Run check
        </button>
      </div>
      {result && (
        <div className={`sim-result ${result.ok ? 'ok' : 'bad'}`}>
          <div>Stress: {result.stressMpa.toFixed(2)} MPa</div>
          <div>Tip sag: {result.deflectionMm.toFixed(3)} mm</div>
          <div>Safety factor: {Number.isFinite(result.safetyFactor) ? result.safetyFactor.toFixed(2) : 'safe'}</div>
          <div>Mass: {result.massG.toFixed(1)} g</div>
          <div>{result.message}</div>
        </div>
      )}
      <p className="muted small">First-order cantilever check: one end fixed, the load at the other end. It gives a quick idea of stress, sag and safety factor before you print; it is not a full FEA study.</p>
    </section>
  );
}

export function GenerativeSection() {
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const generativeDesign = useStore((s) => s.generativeDesign);
  const [wall, setWall] = useState(2);
  const [spacing, setSpacing] = useState(12);
  const [holeDiameter, setHoleDiameter] = useState(6);
  return (
    <section className="section">
      <div className="section-head">
        <h3>Generative design</h3>
      </div>
      <NumField label="Wall (mm)" value={wall} min={0.2} step={0.5} onChange={setWall} />
      <NumField label="Hole spacing (mm)" value={spacing} min={2} step={1} onChange={setSpacing} />
      <NumField label="Hole diameter (mm)" value={holeDiameter} min={0.5} step={0.5} onChange={setHoleDiameter} />
      <button type="button" className="btn wide primary" disabled={!selected || selected.blocker} onClick={() => generativeDesign({ wall, spacing, holeDiameter })}>
        Generate lightened concept
      </button>
      <p className="muted small">Generative design hollows the selected model with a shell and cuts a grid of lightening holes through it. It adds the lightened result next to the original as a new model. Check the result before printing.</p>
    </section>
  );
}
