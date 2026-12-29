import { useState } from 'react';
import { SHAPE_LABELS, useStore } from '../../store';
import { PART_LIBRARY } from '../../../core/parts';
import { CALIBRATION_TOOLS } from '../../../core/calibration';
import { SVG_DEFAULT_DEPTH, SVG_DEFAULT_WIDTH } from '../../../core/svg';
import { NumField } from './controls';
import { SHAPES } from './constants';

export function ShapeSection({ active }: { active: boolean }) {
  const addShape = useStore((s) => s.addShape);
  const toolActive = useStore((s) => s.tool !== null);
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Add shape</h3>
      </div>
      <div className="btn-grid">
        {SHAPES.map((k) => (
          <button key={k} className="btn" onClick={() => addShape(k)} disabled={toolActive}>
            {SHAPE_LABELS[k]}
          </button>
        ))}
      </div>
    </section>
  );
}

export function PartsSection({ active }: { active: boolean }) {
  const addPart = useStore((s) => s.addPart);
  const toolActive = useStore((s) => s.tool !== null);
  const [partId, setPartId] = useState(PART_LIBRARY[0].id);
  const partDef = PART_LIBRARY.find((p) => p.id === partId);
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Part library</h3>
      </div>
      <label className="field">
        <span className="field-label">Part</span>
        <span className="field-input">
          <select value={partId} onChange={(e) => setPartId(e.target.value)} disabled={toolActive}>
            {PART_LIBRARY.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </span>
      </label>
      <p className="muted small">{partDef?.description}</p>
      <button
        className="btn wide"
        disabled={toolActive}
        onClick={() => addPart(partId)}
        title="Add the part to the current plate"
      >
        Add part
      </button>
    </section>
  );
}

export function CalibrationSection({ active }: { active: boolean }) {
  const addCalibration = useStore((s) => s.addCalibration);
  const setSettings = useStore((s) => s.setSettings);
  const toolActive = useStore((s) => s.tool !== null);
  const [calId, setCalId] = useState(CALIBRATION_TOOLS[0].id);
  const calDef = CALIBRATION_TOOLS.find((c) => c.id === calId);
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Calibration</h3>
      </div>
      <label className="field">
        <span className="field-label">Test</span>
        <span className="field-input">
          <select value={calId} onChange={(e) => setCalId(e.target.value)} disabled={toolActive}>
            {CALIBRATION_TOOLS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </span>
      </label>
      <p className="muted small">{calDef?.description}</p>
      {calDef?.recommended && (
        <p className="muted small">Guided settings for this test are applied when you add it.</p>
      )}
      <button
        className="btn wide"
        disabled={toolActive}
        onClick={() => {
          if (calDef?.recommended) setSettings(calDef.recommended);
          addCalibration(calId);
        }}
        title="Add the calibration test to the center of the plate"
      >
        Add test
      </button>
      <p className="muted small">Add one test per plate. Each test goes in the middle of the bed.</p>
    </section>
  );
}

export function TextSection({ active }: { active: boolean }) {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const toolActive = useStore((s) => s.tool !== null);
  const addTextObject = useStore((s) => s.addTextObject);
  const embossText = useStore((s) => s.embossText);
  const userFonts = useStore((s) => s.userFonts);
  const textFontId = useStore((s) => s.textFontId);
  const addFont = useStore((s) => s.addFont);
  const setTextFont = useStore((s) => s.setTextFont);
  const removeFont = useStore((s) => s.removeFont);
  const [textValue, setTextValue] = useState('Hello');
  const [textHeight, setTextHeight] = useState(10);
  const [textDepth, setTextDepth] = useState(2);
  const hasSelection = selectedIds.length === 1 && !!selectedId && !selected?.blocker;
  const canEdit = hasSelection && !toolActive;
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>Text</h3>
      </div>
      <label className="field col">
        <span className="field-label">Text</span>
        <input
          type="text"
          value={textValue}
          maxLength={120}
          placeholder="Hello"
          onChange={(e) => setTextValue(e.target.value)}
        />
      </label>
      <NumField label="Height (mm)" value={textHeight} min={2} max={100} step={1} onChange={setTextHeight} />
      <NumField label="Depth (mm)" value={textDepth} min={0.2} max={50} step={0.5} onChange={setTextDepth} />
      <label className="field">
        <span className="field-label">Font</span>
        <span className="field-input">
          <select value={textFontId} onChange={(e) => setTextFont(e.target.value)} disabled={toolActive}>
            <option value="block">Block (built-in)</option>
            {userFonts.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </span>
      </label>
      <div className="btn-row">
        <button
          className="btn"
          disabled={toolActive}
          onClick={() => void addFont()}
          title="Add a TTF, OTF or WOFF font file"
        >
          Add font…
        </button>
        {textFontId !== 'block' && (
          <button
            className="btn danger"
            disabled={toolActive}
            onClick={() => void removeFont(textFontId)}
            title="Remove this font from the list"
          >
            Remove font
          </button>
        )}
      </div>
      <div className="btn-row">
        <button
          className="btn"
          disabled={toolActive}
          onClick={() => void addTextObject(textValue, textHeight, textDepth, textFontId)}
          title="Add the text as a new object on the plate"
        >
          Add as object
        </button>
        <button
          className="btn"
          disabled={!canEdit}
          onClick={() => selectedId && void embossText(selectedId, textValue, textHeight, textDepth, textFontId)}
          title="Raise the text on the top of the selected model"
        >
          Emboss on top
        </button>
      </div>
      <p className="muted small">
        The built-in block font has A–Z, 0–9 and common symbols. Added fonts (TTF, OTF or WOFF; not TTC or WOFF2) print in
        their own style, with upper and lower case. Height is the height of a capital letter. Emboss puts the text on the top of
        the selected model.
      </p>
    </section>
  );
}

export function SvgSection({ active }: { active: boolean }) {
  const importSvg = useStore((s) => s.importSvg);
  const busy = useStore((s) => s.busy);
  const [svgWidth, setSvgWidth] = useState(SVG_DEFAULT_WIDTH);
  const [svgDepth, setSvgDepth] = useState(SVG_DEFAULT_DEPTH);
  const pickSvg = async () => {
    try {
      const files = await window.api.openSvg();
      if (files.length) void importSvg(files[0], svgWidth, svgDepth);
    } catch (err) {
      useStore.setState({
        notice: { kind: 'error', text: err instanceof Error ? err.message : 'Could not open the SVG file dialog.' },
      });
    }
  };
  if (!active) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h3>SVG logo</h3>
      </div>
      <NumField
        label="Width (mm)"
        value={svgWidth}
        min={1}
        max={1000}
        step={1}
        title="Width of the logo on the plate in mm. The height keeps the shape of the logo."
        onChange={setSvgWidth}
      />
      <NumField
        label="Thickness (mm)"
        value={svgDepth}
        min={0.2}
        max={100}
        step={0.5}
        title="Extrusion thickness of the solid in mm"
        onChange={setSvgDepth}
      />
      <button
        type="button"
        className="btn wide"
        disabled={busy}
        onClick={() => void pickSvg()}
        title="Pick an SVG logo file and extrude it into a solid"
      >
        Import SVG…
      </button>
      <p className="muted small">
        Pick a vector logo file (.svg). Its filled shapes become one solid. Holes in the logo stay open. Lines (strokes),
        text and pictures in the file are not extruded. Import in the Shape section also reads .svg files, 50 mm wide and
        3 mm thick.
      </p>
    </section>
  );
}
