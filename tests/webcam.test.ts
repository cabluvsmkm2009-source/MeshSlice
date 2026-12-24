import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { fetchPrinterWebcam, webcamUrlFor } from '../electron/printer';
import { loadStoredState, saveStoredState } from '../src/renderer/persist';
import type { PrinterConfig } from '../src/shared/api';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
const KEY = 'secret-key';

let server: ReturnType<typeof Bun.serve>;
let other: ReturnType<typeof Bun.serve>;
let bare: ReturnType<typeof Bun.serve>;
let base = '';
let otherBase = '';
let bareBase = '';
let keyOnDefault: string | null = null;
let keyOnJpg: string | null = null;
let keyLeakedToOther: string | null = null;
let hits: string[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      hits.push(url.pathname + url.search);
      if (url.pathname === '/webcam/' && url.searchParams.get('action') === 'snapshot') {
        keyOnDefault = req.headers.get('x-api-key');
        return new Response(PNG, { headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname === '/cam/shot.jpg') {
        keyOnJpg = req.headers.get('x-api-key');
        return new Response(JPG, { headers: { 'content-type': 'image/jpeg' } });
      }
      if (url.pathname === '/cam/redirect-other') {
        return new Response(null, { status: 302, headers: { location: `${otherBase}/shot.jpg` } });
      }
      if (url.pathname === '/cam/redirect-same') {
        return new Response(null, { status: 302, headers: { location: '/cam/shot.jpg' } });
      }
      if (url.pathname === '/cam/stream') {
        return new Response('--frame\n', { headers: { 'content-type': 'multipart/x-mixed-replace; boundary=frame' } });
      }
      if (url.pathname === '/cam/endless') {
        return new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(new Uint8Array(256 * 1024));
            },
          }),
          { headers: { 'content-type': 'image/png' } },
        );
      }
      if (url.pathname === '/cam/page') {
        return new Response('<html>login</html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      if (url.pathname === '/cam/empty') {
        return new Response(new Uint8Array(0), { headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname === '/cam/big') {
        return new Response(new Uint8Array(5 * 1024 * 1024 + 1), { headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname === '/cam/refuse') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      if (url.pathname === '/cam/needs-key') {
        return req.headers.get('x-api-key') === KEY
          ? new Response(JPG, { headers: { 'content-type': 'image/jpeg' } })
          : new Response('no', { status: 401 });
      }
      return new Response('not found', { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;

  // A camera on another host: it must never get the printer API key.
  other = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      keyLeakedToOther = req.headers.get('x-api-key');
      if (url.pathname === '/shot.jpg' && !keyLeakedToOther) {
        return new Response(JPG, { headers: { 'content-type': 'image/jpeg' } });
      }
      return new Response('no', { status: 401 });
    },
  });
  otherBase = `http://127.0.0.1:${other.port}`;

  // A printer that answers every request with 404, as raw Moonraker does for /webcam/.
  bare = Bun.serve({ port: 0, fetch: () => new Response('not found', { status: 404 }) });
  bareBase = `http://127.0.0.1:${bare.port}`;
});

afterAll(() => {
  server.stop(true);
  other.stop(true);
  bare.stop(true);
});

beforeEach(() => {
  keyOnDefault = null;
  keyOnJpg = null;
  keyLeakedToOther = null;
  hits = [];
});

function octo(over: Partial<PrinterConfig> = {}): PrinterConfig {
  return { id: 'octo', name: 'Shop', kind: 'octoprint', url: base, apiKey: KEY, ...over };
}
function moon(over: Partial<PrinterConfig> = {}): PrinterConfig {
  return { id: 'moon', name: 'Klipper', kind: 'moonraker', url: base, apiKey: '', ...over };
}

describe('webcam URL', () => {
  test('empty URL uses the default snapshot path on the printer address', () => {
    expect(webcamUrlFor(octo())).toBe(`${base}/webcam/?action=snapshot`);
    expect(webcamUrlFor(moon())).toBe(`${base}/webcam/?action=snapshot`);
    expect(webcamUrlFor(octo({ url: `${base}/` }))).toBe(`${base}/webcam/?action=snapshot`);
    expect(webcamUrlFor(octo({ webcamUrl: '   ' }))).toBe(`${base}/webcam/?action=snapshot`);
  });

  test('a path joins the printer address, a full URL stays as it is', () => {
    expect(webcamUrlFor(octo({ webcamUrl: '/cam/shot.jpg' }))).toBe(`${base}/cam/shot.jpg`);
    expect(webcamUrlFor(octo({ webcamUrl: `${base}/cam/shot.jpg?v=2` }))).toBe(`${base}/cam/shot.jpg?v=2`);
    expect(webcamUrlFor(octo({ webcamUrl: ' https://cam.example.com/live.jpg ' }))).toBe('https://cam.example.com/live.jpg');
  });

  test('bad URLs give a clear error', () => {
    expect(() => webcamUrlFor(octo({ webcamUrl: 'file:///etc/passwd' }))).toThrow('must start with http:// or https://');
    expect(() => webcamUrlFor(octo({ webcamUrl: 'ftp://cam.local/shot.jpg' }))).toThrow('must start with http:// or https://');
    expect(() => webcamUrlFor(octo({ url: 'http://[bad', webcamUrl: '' }))).toThrow('webcam address is not valid');
    expect(() => webcamUrlFor(octo({ url: '' }))).toThrow('printer address is empty');
  });
});

describe('webcam snapshot', () => {
  test('default camera returns the picture as a PNG data URL', async () => {
    const res = await fetchPrinterWebcam(octo());
    expect(res.ok).toBe(true);
    expect(res.error).toBeUndefined();
    expect(res.dataUrl).toBe(`data:image/png;base64,${Buffer.from(PNG).toString('base64')}`);
    expect(hits).toEqual(['/webcam/?action=snapshot']);
  });

  test('the API key goes to the printer camera, but not for Moonraker without a key', async () => {
    await fetchPrinterWebcam(octo());
    expect(keyOnDefault).toBe(KEY);
    await fetchPrinterWebcam(moon());
    expect(keyOnDefault).toBeNull();
  });

  test('a custom URL on the printer works as a path or a full URL, with the key', async () => {
    const relative = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/shot.jpg' }));
    expect(relative.ok).toBe(true);
    expect(relative.dataUrl).toBe(`data:image/jpeg;base64,${Buffer.from(JPG).toString('base64')}`);
    expect(keyOnJpg).toBe(KEY);

    keyOnJpg = null;
    const full = await fetchPrinterWebcam(octo({ webcamUrl: `${base}/cam/shot.jpg` }));
    expect(full.ok).toBe(true);
    expect(keyOnJpg).toBe(KEY);

    const needed = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/needs-key' }));
    expect(needed.ok).toBe(true);
  });

  test('a camera on another host works and does not get the API key', async () => {
    const res = await fetchPrinterWebcam(octo({ webcamUrl: `${otherBase}/shot.jpg` }));
    expect(res.ok).toBe(true);
    expect(res.dataUrl).toBe(`data:image/jpeg;base64,${Buffer.from(JPG).toString('base64')}`);
    expect(keyLeakedToOther).toBeNull();
  });

  test('redirects are followed by hand: the key stays on the printer host only', async () => {
    const same = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/redirect-same' }));
    expect(same.ok).toBe(true);
    expect(same.dataUrl).toBe(`data:image/jpeg;base64,${Buffer.from(JPG).toString('base64')}`);
    expect(keyOnJpg).toBe(KEY);

    const cross = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/redirect-other' }));
    expect(cross.ok).toBe(true);
    expect(cross.dataUrl).toBe(`data:image/jpeg;base64,${Buffer.from(JPG).toString('base64')}`);
    expect(keyLeakedToOther).toBeNull();
  });

  test('a live stream URL gets a snapshot hint, and a missing default camera on Klipper mentions Mainsail', async () => {
    const stream = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/stream' }));
    expect(stream.ok).toBe(false);
    expect(stream.error).toContain('live stream address');
    expect(stream.error).toContain('/webcam/?action=snapshot');

    const moonDefault = await fetchPrinterWebcam(moon({ url: bareBase }));
    expect(moonDefault.ok).toBe(false);
    expect(moonDefault.error).toContain('status 404');
    expect(moonDefault.error).toContain('Mainsail or Fluidd');

    const octoDefault = await fetchPrinterWebcam(octo({ url: bareBase }));
    expect(octoDefault.ok).toBe(false);
    expect(octoDefault.error).toContain('status 404');
    expect(octoDefault.error).not.toContain('Mainsail');
  });

  test('an endless image reply stops at the 5 MB cap', async () => {
    const started = Date.now();
    const res = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/endless' }));
    expect(res.ok).toBe(false);
    expect(res.error).toContain('too large');
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test('a non-image answer, a refusal and a missing page give clear errors', async () => {
    const page = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/page' }));
    expect(page.ok).toBe(false);
    expect(page.error).toContain('did not return an image');
    expect(page.error).toContain('text/html');

    const refused = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/refuse' }));
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('refused the request');
    expect(refused.error).toContain('401');

    const missing = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/missing' }));
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('status 404');
  });

  test('an empty or too large picture is rejected', async () => {
    const empty = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/empty' }));
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain('empty picture');

    const big = await fetchPrinterWebcam(octo({ webcamUrl: '/cam/big' }));
    expect(big.ok).toBe(false);
    expect(big.error).toContain('too large');
  });

  test('an unreachable camera or a bad URL returns an error instead of throwing', async () => {
    const dead = await fetchPrinterWebcam(octo({ url: 'http://127.0.0.1:1' }));
    expect(dead.ok).toBe(false);
    expect(dead.error).toContain('Could not reach the webcam');
    expect(dead.error).toContain('http://127.0.0.1:1');

    const deadCam = await fetchPrinterWebcam(octo({ webcamUrl: 'http://127.0.0.1:1/shot.jpg' }));
    expect(deadCam.ok).toBe(false);
    expect(deadCam.error).toContain('Could not reach the webcam at http://127.0.0.1:1');

    const bad = await fetchPrinterWebcam(octo({ webcamUrl: 'file:///etc/passwd' }));
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('must start with http:// or https://');
  });
});

describe('webcam URL is kept between starts', () => {
  const store = new Map<string, string>();
  const hadLocal = 'localStorage' in globalThis;
  const savedLocal = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    if (hadLocal) {
      Object.defineProperty(globalThis, 'localStorage', { value: savedLocal, configurable: true, writable: true });
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  test('saved printers keep the webcam URL, and old printers without one still load', () => {
    saveStoredState({
      printers: [
        { id: 'a', name: 'A', kind: 'octoprint', url: 'http://a', apiKey: 'k', webcamUrl: ' /cam/shot.jpg ' },
        { id: 'b', name: 'B', kind: 'moonraker', url: 'http://b', apiKey: '' },
      ],
      activePrinterId: 'a',
    } as Parameters<typeof saveStoredState>[0]);
    const loaded = loadStoredState();
    expect(loaded.printers?.length).toBe(2);
    expect(loaded.printers?.[0].webcamUrl).toBe('/cam/shot.jpg');
    expect('webcamUrl' in (loaded.printers?.[1] ?? {})).toBe(false);
    expect(loaded.activePrinterId).toBe('a');
  });

  test('a non-text webcam value is dropped', () => {
    store.set(
      'meshslice:state:v1',
      JSON.stringify({
        printers: [{ id: 'a', name: 'A', kind: 'octoprint', url: 'http://a', apiKey: 'k', webcamUrl: 42 }],
      }),
    );
    const loaded = loadStoredState();
    expect(loaded.printers?.length).toBe(1);
    expect('webcamUrl' in (loaded.printers?.[0] ?? {})).toBe(false);
  });
});
