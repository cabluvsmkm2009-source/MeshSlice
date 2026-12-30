import { Modal } from './Modal';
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
  return (
    <Modal
      title={
        <>
          <img className="about-logo" src="./icon.png" alt="" draggable={false} />
          About MeshSlice Studio
        </>
      }
      label="About MeshSlice Studio"
      className="narrow"
      onClose={onClose}
    >
      <p className="small">
        MeshSlice Studio <strong>{version ? `version ${version}` : 'version…'}</strong>
      </p>
      <p className="muted small">3D modeling and slicing in one desktop app.</p>
      <p className="muted small">Built with Electron, React, Three.js and the open-source Manifold geometry kernel.</p>
      <div className="print-actions">
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
