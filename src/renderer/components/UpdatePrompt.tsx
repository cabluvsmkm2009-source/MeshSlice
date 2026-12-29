import { useEffect } from 'react';
import { useStore } from '../store';

/** Start-up prompt: the update check found a newer version. Asks before it downloads and installs. */
export function UpdatePrompt() {
  const prompt = useStore((s) => s.updatePrompt);
  const recovery = useStore((s) => s.recovery);
  const info = useStore((s) => s.updateInfo);
  const downloading = useStore((s) => s.updateDownloading);
  const progress = useStore((s) => s.updateProgress);
  const dismiss = useStore((s) => s.dismissUpdatePrompt);
  const downloadUpdate = useStore((s) => s.downloadUpdate);
  const installDownloadedUpdate = useStore((s) => s.installDownloadedUpdate);

  useEffect(() => {
    if (!prompt || recovery) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useStore.getState().updateDownloading) dismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prompt, recovery, dismiss]);

  if (!prompt || recovery) return null;
  const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
  const asset = info?.asset ?? null;
  const fileName = asset ? (asset.url.split('/').pop() ?? 'the update file') : '';
  const install = async () => {
    await downloadUpdate();
    // A download error shows as a notice; keep the prompt open so the user can try again.
    if (!useStore.getState().downloadedUpdate) return;
    await installDownloadedUpdate();
    dismiss();
  };
  return (
    <div className="modal-overlay">
      <div className="modal-card narrow" role="dialog" aria-label="Update available">
        <div className="modal-head">
          <div className="modal-title">MeshSlice Studio {prompt.version} is available</div>
          <button className="icon-btn" onClick={dismiss} disabled={downloading} title="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">
          <p className="small">
            You have MeshSlice Studio {prompt.currentVersion}. Do you want to install the new version now?
          </p>
          {info?.notes && <p className="muted small">{info.notes}</p>}
          {downloading ? (
            <>
              <div className="update-bar">
                <div
                  className="update-bar-fill"
                  style={{
                    width: progress?.total
                      ? `${Math.min(100, (100 * progress.received) / progress.total)}%`
                      : '100%',
                  }}
                />
              </div>
              <p className="muted small">
                Downloading… {progress ? mb(progress.received) : '0.0 MB'}
                {progress?.total ? ` of ${mb(progress.total)}` : ''}
              </p>
            </>
          ) : asset ? (
            <p className="muted small">
              MeshSlice Studio downloads {fileName}, checks it, then installs the new version. On macOS, MeshSlice Studio
              replaces the app with the new version and starts it again.
            </p>
          ) : (
            <p className="muted small">
              The update feed has no download for this system ({info?.platform ?? 'unknown'}). Use Help › Check for
              Updates to check again.
            </p>
          )}
          <div className="print-actions">
            {asset ? (
              <>
                <button className="btn primary" onClick={() => void install()} disabled={downloading}>
                  {downloading ? 'Downloading…' : 'Install update'}
                </button>
                <button className="btn" onClick={dismiss} disabled={downloading}>
                  Not now
                </button>
              </>
            ) : (
              <button className="btn" onClick={dismiss}>
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
