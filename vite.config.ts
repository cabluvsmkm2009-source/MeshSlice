import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Set the page security policy: strict in builds, with the dev server hooks in development. */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'meshslice-csp',
    transformIndexHtml(html, ctx) {
      const dev = Boolean(ctx.server);
      const script = dev ? "'self' 'unsafe-inline' 'wasm-unsafe-eval'" : "'self' 'wasm-unsafe-eval'";
      const connect = dev ? "'self' ws://localhost:5173 http://localhost:5173" : "'self'";
      // Webcam snapshots use data: URLs. Live MJPEG streams load directly from the printer's http/https address.
      const policy = `default-src 'self'; script-src ${script}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; font-src 'self' data:; connect-src ${connect}; worker-src 'self' blob:`;
      return html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, (tag) =>
        tag.replace(/content="[^"]*"/, `content="${policy}"`),
      );
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), contentSecurityPolicy()],
  build: {
    outDir: 'dist',
    // Note: not "assets" — cloud-synced folders (OneDrive) can rename that folder mid-sync.
    assetsDir: 'static',
    emptyOutDir: true,
    target: 'chrome156',
    chunkSizeWarningLimit: 4000,
  },
  // Classic worker bundle so the built app can start it from a file:// page.
  worker: {
    format: 'iife',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  optimizeDeps: {
    exclude: ['manifold-3d'],
  },
});
