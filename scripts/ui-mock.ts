// Mock OctoPrint, Moonraker, PrusaLink and camera server for the live UI check.
import zlib from 'node:zlib';

declare const Bun: {
  serve(options: { port: number; idleTimeout?: number; fetch(req: Request): Response | Promise<Response> }): {
    port: number;
    stop(closeActiveConnections?: boolean): void;
  };
};

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, data.length);
  const out = new Uint8Array(12 + data.length);
  out.set(len, 0);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  new DataView(out.buffer).setUint32(8 + data.length, crc32(crcInput));
  return out;
}
function makePng(w: number, h: number, rgb: [number, number, number], stripe: [number, number, number]): Uint8Array {
  const raw = new Uint8Array((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const c = y > h * 0.35 && y < h * 0.65 ? stripe : rgb;
      raw[row + 1 + x * 3] = c[0];
      raw[row + 2 + x * 3] = c[1];
      raw[row + 3 + x * 3] = c[2];
    }
  }
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', new Uint8Array(0))];
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

const snapshotPng = makePng(320, 180, [26, 42, 68], [238, 170, 60]);
const livePng = makePng(320, 180, [18, 58, 46], [80, 210, 160]);

export type MockState = {
  octo: { state: string; file: string; progress: number; uploads: string[]; commands: string[][]; uploadMs: number };
  moon: { state: string; file: string; progress: number; layer: number; layers: number; uploads: string[]; scripts: string[] };
  prusa: { state: string; file: string; progress: number; uploads: string[]; started: number };
  streamOk: boolean;
  missingStreamOk: boolean;
  spoolman: { left: number; used: number[] };
};

/** Start the mock printer and camera server on a free local port. */
export function startUiMock() {
  const mock: MockState = {
    octo: { state: 'idle', file: '', progress: 0, uploads: [], commands: [], uploadMs: 0 },
    moon: { state: 'standby', file: '', progress: 0, layer: 0, layers: 0, uploads: [], scripts: [] },
    prusa: { state: 'IDLE', file: '', progress: 0, uploads: [], started: 0 },
    streamOk: true,
    missingStreamOk: false,
    spoolman: { left: 800, used: [] },
  };

  function liveStreamResponse(): Response {
    const enc = new TextEncoder();
    const timerRef: { t: ReturnType<typeof setInterval> | null } = { t: null };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const push = () => {
          try {
            controller.enqueue(enc.encode(`--frame\r\nContent-Type: image/png\r\nContent-Length: ${livePng.length}\r\n\r\n`));
            controller.enqueue(livePng);
            controller.enqueue(enc.encode('\r\n'));
          } catch {
            if (timerRef.t) clearInterval(timerRef.t);
            timerRef.t = null;
          }
        };
        push();
        timerRef.t = setInterval(push, 700);
      },
      cancel() {
        if (timerRef.t) clearInterval(timerRef.t);
        timerRef.t = null;
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
        'Cache-Control': 'no-store',
      },
    });
  }

  const server = Bun.serve({
    port: 0,
    idleTimeout: 60,
    async fetch(req) {
      const url = new URL(req.url);
      const p = url.pathname;
      if (p.startsWith('/api/v1/spool/7')) {
        if (p.endsWith('/use')) {
          const { use_weight } = (await req.json()) as { use_weight: number };
          mock.spoolman.used.push(use_weight);
          mock.spoolman.left -= use_weight;
        }
        return Response.json({ id: 7, remaining_weight: mock.spoolman.left, filament: { name: 'Test PLA', material: 'PLA' } });
      }
      if (p === '/api/version') return Response.json({ text: '1.10.0', api: '0.9.0', server: 'mock' });
      if (p === '/api/job' && req.method === 'GET') {
        return Response.json({
          job: { file: { name: mock.octo.file } },
          progress: { completion: mock.octo.progress, printTime: 120, printTimeLeft: 300 },
          state: mock.octo.state === 'printing' ? 'Printing' : mock.octo.state === 'paused' ? 'Paused' : 'Operational',
        });
      }
      if (p === '/api/printer' && req.method === 'GET') {
        return Response.json({
          temperature: { tool0: { actual: 210, target: 210 }, bed: { actual: 60, target: 60 } },
          state: {
            text:
              mock.octo.state === 'error'
                ? 'Error'
                : mock.octo.state === 'printing'
                  ? 'Printing'
                  : mock.octo.state === 'paused'
                    ? 'Paused'
                    : 'Operational',
            flags: {
              printing: mock.octo.state === 'printing',
              paused: mock.octo.state === 'paused',
              error: mock.octo.state === 'error',
              closedOrError: false,
            },
          },
        });
      }
      if (p === '/api/job' && req.method === 'POST') {
        const body = (await req.json()) as { command?: string; action?: string };
        if (body.command === 'cancel') {
          mock.octo.state = 'idle';
          mock.octo.progress = 0;
          mock.octo.file = '';
        } else if (body.action === 'pause') mock.octo.state = 'paused';
        else if (body.action === 'resume') mock.octo.state = 'printing';
        return new Response(null, { status: 204 });
      }
      if (p === '/api/files/local' && req.method === 'POST') {
        const form = await req.formData();
        const f = form.get('file');
        const name = f instanceof File ? f.name : 'upload.gcode';
        if (mock.octo.uploadMs > 0) await new Promise((r) => setTimeout(r, mock.octo.uploadMs));
        mock.octo.uploads.push(name);
        mock.octo.file = name;
        mock.octo.progress = 35;
        mock.octo.state = 'printing';
        return Response.json({ effectivePrint: true });
      }
      if (p === '/api/printer/command' && req.method === 'POST') {
        const body = (await req.json()) as { commands?: string[] };
        mock.octo.commands.push(Array.isArray(body.commands) ? body.commands : []);
        return new Response(null, { status: 204 });
      }

      if (p === '/server/info') {
        return Response.json({
          result: { moonraker_version: '0.9.0', klippy_connected: true, klippy_state: 'ready' },
        });
      }
      if (p === '/printer/objects/query') {
        const printing = mock.moon.state === 'printing' || mock.moon.state === 'paused' || mock.moon.state === 'error';
        return Response.json({
          result: {
            status: {
              print_stats: {
                filename: mock.moon.file,
                state: mock.moon.state,
                print_duration: printing ? 600 : 0,
                message: mock.moon.state === 'error' ? 'Heater failed' : '',
                info: printing ? { current_layer: mock.moon.layer, total_layer: mock.moon.layers } : {},
              },
              virtual_sdcard: { progress: mock.moon.progress / 100 },
              display_status: { progress: mock.moon.progress / 100 },
              extruder: { temperature: 212, target: 210 },
              heater_bed: { temperature: 60, target: 60 },
            },
          },
        });
      }
      if (p === '/server/files/upload' && req.method === 'POST') {
        const form = await req.formData();
        const f = form.get('file');
        const name = f instanceof File ? f.name : 'upload.gcode';
        mock.moon.uploads.push(name);
        mock.moon.file = name;
        return Response.json({ item: { path: name } });
      }
      if (p === '/printer/print/start' && req.method === 'POST') {
        mock.moon.state = 'printing';
        mock.moon.progress = 42;
        mock.moon.layer = 12;
        mock.moon.layers = 150;
        return Response.json({ result: 'ok' });
      }
      if (p === '/printer/print/pause' && req.method === 'POST') {
        mock.moon.state = 'paused';
        return Response.json({ result: 'ok' });
      }
      if (p === '/printer/print/resume' && req.method === 'POST') {
        mock.moon.state = 'printing';
        return Response.json({ result: 'ok' });
      }
      if (p === '/printer/print/cancel' && req.method === 'POST') {
        mock.moon.state = 'standby';
        mock.moon.progress = 0;
        return Response.json({ result: 'ok' });
      }
      if (p === '/printer/gcode/script' && req.method === 'POST') {
        mock.moon.scripts.push(url.searchParams.get('script') ?? '');
        return Response.json({ result: 'ok' });
      }

      if (p === '/api/v1/status' && req.method === 'GET') {
        const printing = mock.prusa.state === 'PRINTING' || mock.prusa.state === 'PAUSED';
        return Response.json({
          printer: {
            state: mock.prusa.state,
            temp_nozzle: 215.5,
            target_nozzle: 215,
            temp_bed: 60,
            target_bed: 60,
            status_printer: { ok: true, message: '' },
          },
          job: printing
            ? {
                id: 7,
                progress: mock.prusa.progress,
                time_printing: 600,
                time_remaining: 900,
                file: { name: mock.prusa.file, display_name: mock.prusa.file },
              }
            : {},
        });
      }
      if (p === '/api/v1/job' && req.method === 'GET') {
        if (mock.prusa.state === 'IDLE') return new Response(null, { status: 204 });
        return Response.json({
          id: 7,
          progress: mock.prusa.progress,
          time_printing: 600,
          time_remaining: 900,
          file: { name: mock.prusa.file },
        });
      }
      if (p === '/api/v1/storage') {
        return Response.json({ storage_list: [{ path: 'usb', read_only: false, available: true }] });
      }
      if (p.startsWith('/api/v1/files/usb/') && (req.method === 'PUT' || req.method === 'POST')) {
        const name = decodeURIComponent(p.slice('/api/v1/files/usb/'.length));
        if (req.method === 'PUT') {
          mock.prusa.uploads.push(name);
          mock.prusa.file = name;
        } else {
          mock.prusa.started++;
          mock.prusa.state = 'PRINTING';
          mock.prusa.progress = 25;
        }
        return new Response(null, { status: req.method === 'PUT' ? 201 : 204 });
      }
      if (p === '/api/v1/job/7/pause' && req.method === 'PUT') {
        mock.prusa.state = 'PAUSED';
        return new Response(null, { status: 204 });
      }
      if (p === '/api/v1/job/7/resume' && req.method === 'PUT') {
        mock.prusa.state = 'PRINTING';
        return new Response(null, { status: 204 });
      }
      if (p === '/api/v1/job/7' && req.method === 'DELETE') {
        mock.prusa.state = 'IDLE';
        return new Response(null, { status: 204 });
      }

      if (p === '/webcam/' && url.searchParams.get('action') === 'snapshot') {
        return new Response(Buffer.from(snapshotPng), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } });
      }
      if (p === '/hang' && url.searchParams.get('action') === 'stream') {
        return new Response(new ReadableStream({}), {
          headers: { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store' },
        });
      }
      if ((p === '/webcam/' || p === '/missing') && url.searchParams.get('action') === 'stream') {
        if (p === '/webcam/' ? !mock.streamOk : !mock.missingStreamOk) {
          return new Response('stream not found', { status: 404 });
        }
        return liveStreamResponse();
      }
      return new Response('not found', { status: 404 });
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  return { server, base, mock };
}
