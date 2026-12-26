import { useEffect } from 'react';
import { useStore } from '../store';

/** Updates window, opened from the title bar Help menu (Check for Updates…). */
export function UpdateDialog({ onClose }: { onClose: () => void }) {
  const updateFeedUrl = useStore((s) => s.updateFeedUrl);
  const updateAutoCheck = useStore((s) => s.updateAutoCheck);
  const updateInfo = useStore((s) => s.updateInfo);
  const updateChecking = useStore((s) => s.updateChecking);
  const updateDownloading = useStore((s) => s.updateDownloading);
  const updateProgress = useStore((s) => s.updateProgress);
  const downloadedUpdate = useStore((s) => s.downloadedUpdate);
  const updateInstallMessage = useStore((s) => s.updateInstallMessage);
  const setUpdateFeedUrl = useStore((s) => s.setUpdateFeedUrl);
  const setUpdateAutoCheck = useStore((s) => s.setUpdateAutoCheck);
  const checkForUpdate = useStore((s) => s.checkForUpdate);
  const downloadUpdate = useStore((s) => s.downloadUpdate);
  const installDownloadedUpdate = useStore((s) => s.installDownloadedUpdate);
  const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const status = (() => {
    if (updateChecking) return <p className="muted small update-status">Checking for updates…</p>;
    if (!updateInfo) return null;
    if (!updateInfo.ok) {
      return <p className="update-status err small">{updateInfo.error ?? 'The update check failed.'}</p>;
    }
    if (!updateInfo.updateAvailable) {
      return <p className="muted small update-status">MeshSlice Studio {updateInfo.currentVersion} is up to date.</p>;
    }
    return (
      <>
        <p className="update-status small">
          MeshSlice Studio <strong>{updateInfo.latestVersion}</strong> is available (you have {updateInfo.currentVersion}).
        </p>
        {updateInfo.notes && <p className="muted small update-notes">{updateInfo.notes}</p>}
        {!updateInfo.asset ? (
          <p className="muted small update-status">
            The update feed has no download for this system ({updateInfo.platform}).
          </p>
        ) : downloadedUpdate ? (
          <button className="btn wide primary" onClick={() => void installDownloadedUpdate()}>
            Install update
          </button>
        ) : updateDownloading ? (
          <>
            <div className="update-bar">
              <div
                className="update-bar-fill"
                style={{
                  width: updateProgress?.total ? `${Math.min(100, (100 * updateProgress.received) / updateProgress.total)}%` : '100%',
                }}
              />
            </div>
            <p className="muted small update-status">
              Downloading… {updateProgress ? mb(updateProgress.received) : '0.0 MB'}
              {updateProgress?.total ? ` of ${mb(updateProgress.total)}` : ''}
            </p>
          </>
        ) : (
          <button className="btn wide" onClick={() => void downloadUpdate()}>
            Download update
          </button>
        )}
      </>
    );
  })();

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-card narrow"
        role="dialog"
        aria-label="Updates"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title">Updates</div>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <label className="field col">
            <span className="field-label">Update feed address</span>
            <input
              type="text"
              value={updateFeedUrl}
              placeholder="https://example.com/meshslice/latest.json"
              onChange={(e) => setUpdateFeedUrl(e.target.value)}
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={updateAutoCheck}
              onChange={(e) => setUpdateAutoCheck(e.target.checked)}
            />
            <span className="small">Check when MeshSlice Studio starts</span>
          </label>
          <button
            className="btn wide"
            disabled={updateChecking || updateDownloading || !updateFeedUrl.trim()}
            onClick={() => void checkForUpdate(false)}
            title="Read the update feed and look for a newer version"
          >
            {updateChecking ? 'Checking…' : 'Check for updates'}
          </button>
          {status}
          {downloadedUpdate && !updateInstallMessage && (
            <p className="muted small update-status">
              MeshSlice Studio {downloadedUpdate.version} is downloaded and checked.
            </p>
          )}
          {updateInstallMessage && <p className="update-status err small">{updateInstallMessage}</p>}
          <p className="muted small">
            The feed is a small JSON file (latest.json) with the version, notes and download links. A new address
            needs your OK in a MeshSlice Studio dialog before MeshSlice Studio uses it. Downloads are checked with SHA-256, and the
            install asks before it starts.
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
