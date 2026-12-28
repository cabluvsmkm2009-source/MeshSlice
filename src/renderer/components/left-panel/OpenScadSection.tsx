import { useEffect, useState } from 'react';
import { useStore } from '../../store';

/** OpenSCAD panel part: program path, parameters and a button to render a .scad file. */
export function OpenScadSection() {
  const openScadPath = useStore((s) => s.openScadPath);
  const openScadParams = useStore((s) => s.openScadParams);
  const openScadVersion = useStore((s) => s.openScadVersion);
  const openScadChecked = useStore((s) => s.openScadChecked);
  const setOpenScadPath = useStore((s) => s.setOpenScadPath);
  const setOpenScadParams = useStore((s) => s.setOpenScadParams);
  const detectOpenScad = useStore((s) => s.detectOpenScad);
  const findOpenScad = useStore((s) => s.findOpenScad);
  const importFiles = useStore((s) => s.importFiles);
  const busy = useStore((s) => s.busy);
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    void detectOpenScad();
  }, [detectOpenScad]);
  const openScad = async () => {
    const files = await window.api.openScad();
    if (files.length) void importFiles(files);
  };
  return (
    <section className="section">
      <div className="section-head">
        <h3>OpenSCAD</h3>
      </div>
      <label className="field col">
        <span className="field-label">Program path</span>
        <input
          type="text"
          value={openScadPath}
          placeholder="/path/to/openscad"
          onChange={(e) => setOpenScadPath(e.target.value)}
        />
      </label>
      <button
        className="btn wide"
        disabled={finding}
        onClick={async () => {
          setFinding(true);
          try {
            await findOpenScad();
          } finally {
            setFinding(false);
          }
        }}
        title="Look for OpenSCAD at the path above, then in the usual install places"
      >
        {finding ? 'Looking…' : 'Find OpenSCAD'}
      </button>
      <p className="muted small">
        {openScadVersion
          ? openScadVersion === 'of an unknown version'
            ? 'OpenSCAD is ready.'
            : `OpenSCAD ${openScadVersion} is ready.`
          : openScadChecked
            ? 'OpenSCAD was not found. Install it from openscad.org, or type the program path.'
            : openScadPath
              ? 'OpenSCAD is not checked yet. Click Find OpenSCAD.'
              : 'OpenSCAD is not set. Install it from openscad.org, or type the program path.'}
      </p>
      <label className="field col">
        <span className="field-label">Parameters</span>
        <input
          type="text"
          value={openScadParams}
          placeholder="size=30; holes=4"
          onChange={(e) => setOpenScadParams(e.target.value)}
        />
      </label>
      <p className="muted small">
        Optional name=value pairs for the .scad file, separated by ; (one per line also works). They are passed to
        OpenSCAD with -D.
      </p>
      <button
        className="btn wide"
        disabled={busy}
        onClick={() => void openScad()}
        title="Pick a .scad file and render it with OpenSCAD"
      >
        Render .scad file…
      </button>
      <p className="muted small">Import also reads .scad files. The rendered mesh lands in the middle of the plate.</p>
    </section>
  );
}
