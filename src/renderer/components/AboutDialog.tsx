import { useEffect, useState } from 'react';

/** Small About window: app name, version and a short description. */
export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [version, setVersion] = useState('');
  useEffect(() => {
    void window.api
      .appVersion()
      .then((v) => setVersion(v))
      .catch(() => {});
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-card narrow"
        role="dialog"
        aria-label="About MeshSlice Studio"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title">
            <img className="about-logo" src="./icon.png" alt="" draggable={false} />
            About MeshSlice Studio
          </div>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <p className="small">
            MeshSlice Studio <strong>{version ? `version ${version}` : 'version…'}</strong>
          </p>
          <p className="muted small">3D modeling and slicing in one desktop app.</p>
          <p className="muted small">
            Built with Electron, React, Three.js and the open-source Manifold geometry kernel.
          </p>
          <div className="print-actions">
            <button className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
