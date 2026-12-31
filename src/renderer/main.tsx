import { createRoot } from 'react-dom/client';
import Module from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { setKernel } from '../core/kernel';
import { useStore } from './store';
import { getViewport } from './viewport/instance';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { BootError } from './components/BootError';
import { logPageError, logPageErrors } from './page-errors';
import { currentProjectBytes, flushRecoverySave } from './recovery';
import './styles.css';

logPageErrors();

async function boot(): Promise<void> {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('Missing #root element');
  const wasm = await Module({ locateFile: () => wasmUrl });
  wasm.setup();
  setKernel(wasm);
  // Debug / automation hooks (used by the end-to-end check).
  const hooks = window as unknown as {
    __store: typeof useStore;
    __viewport: typeof getViewport;
    __recovery: { bytes: () => Promise<Uint8Array | string>; flush: typeof flushRecoverySave };
  };
  hooks.__store = useStore;
  hooks.__viewport = getViewport;
  hooks.__recovery = { bytes: () => currentProjectBytes(useStore.getState()), flush: flushRecoverySave };
  createRoot(rootEl).render(
    <ErrorBoundary name="MeshSlice Studio" whole>
      <App />
    </ErrorBoundary>,
  );
}

boot().catch((err) => {
  logPageError(err);
  const rootEl = document.getElementById('root');
  if (rootEl) createRoot(rootEl).render(<BootError error={err} />);
});
