// Simulated OctoPrint, Moonraker and PrusaLink servers around a SimMachine.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SimMachine } from './machine';

const readBody = (req: http.IncomingMessage) =>
  new Promise<Buffer>((done) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => done(Buffer.concat(parts)));
  });

async function uploaded(req: http.IncomingMessage): Promise<{ name: string; gcode: string }> {
  const form = await new Response(new Uint8Array(await readBody(req)), {
    headers: { 'Content-Type': String(req.headers['content-type']) },
  }).formData();
  const f = form.get('file') as File;
  return { name: f.name, gcode: await f.text() };
}

export interface HttpSim {
  url: string;
  stop: () => void;
  /** Lose the network: every connection breaks, and new ones too, while the printer itself goes on. */
  offline: (on: boolean) => void;
  /** The next upload breaks off in the middle. */
  cutNextUpload: () => void;
  /** Uploads get no answer at all, as from a printer that hangs. */
  stall: (on: boolean) => void;
}

export async function startHttpSim(kind: 'octoprint' | 'moonraker' | 'prusalink', m: SimMachine): Promise<HttpSim> {
  const files = new Map<string, string>();
  let away = false;
  let cut = false;
  let stalled = false;
  const server = http.createServer(async (req, res) => {
    if (away) return void req.socket.destroy();
    const upload = /\/upload$|\/files\/local$/.test(req.url ?? '') || (req.method === 'PUT' && /\/files\//.test(req.url ?? ''));
    if (stalled && upload) return void req.resume();
    if (cut && upload) {
      cut = false;
      req.once('data', () => req.socket.destroy());
      return;
    }
    const url = new URL(req.url ?? '/', 'http://sim');
    const send = (body?: unknown) => {
      res.writeHead(body === undefined ? 204 : 200, { 'Content-Type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const at = `${req.method} ${url.pathname}`;
    const printing = m.state === 'printing';
    const paused = m.state === 'paused';
    if (kind === 'octoprint') {
      if (at === 'GET /api/version') return send({ text: 'OctoPrint sim' });
      if (at === 'GET /api/job') {
        return send({
          job: { file: { name: m.file } },
          progress: { completion: m.state === 'stopped' ? 0 : m.progress },
          state: printing ? 'Printing' : paused ? 'Paused' : 'Operational',
        });
      }
      if (at === 'GET /api/printer') {
        return send({
          temperature: { tool0: { actual: 200, target: 200 }, bed: { actual: m.bed, target: 0 } },
          state: { text: printing ? 'Printing' : paused ? 'Paused' : 'Operational', flags: { printing, paused } },
        });
      }
      if (at === 'POST /api/files/local') {
        const f = await uploaded(req);
        m.start(f.name, f.gcode);
        return send({ effectivePrint: true });
      }
      if (at === 'POST /api/job') {
        const b = JSON.parse((await readBody(req)).toString()) as { command: string; action?: string };
        if (b.command === 'cancel') m.stop();
        else if (b.action === 'pause') m.pause();
        else m.resume();
        return send();
      }
      if (at === 'POST /api/printer/command') {
        m.gcodeLines((JSON.parse((await readBody(req)).toString()) as { commands: string[] }).commands);
        return send();
      }
    } else if (kind === 'prusalink') {
      const job = { id: 7, progress: m.progress, time_printing: 60, time_remaining: 60, file: { name: m.file, display_name: m.file } };
      const state = { idle: 'IDLE', printing: 'PRINTING', paused: 'PAUSED', finished: 'FINISHED', stopped: 'STOPPED' }[m.state];
      if (at === 'GET /api/version') return send({ text: 'PrusaLink sim' });
      if (at === 'GET /api/v1/storage') return send({ storage_list: [{ path: 'usb', read_only: false, available: true }] });
      if (at === 'GET /api/v1/job') return m.state === 'idle' ? send() : send(job);
      if (at === 'GET /api/v1/status') {
        return send({
          printer: { state, temp_nozzle: 200, target_nozzle: 200, temp_bed: m.bed, target_bed: 0 },
          ...(m.state === 'idle' || m.state === 'stopped' ? {} : { job }),
        });
      }
      if (url.pathname.startsWith('/api/v1/files/usb/')) {
        const name = decodeURIComponent(url.pathname.slice('/api/v1/files/usb/'.length));
        if (req.method === 'PUT') files.set(name, (await readBody(req)).toString());
        else m.start(name, files.get(name) ?? '');
        return send();
      }
      if (at === 'PUT /api/v1/job/7/pause') return (m.pause(), send());
      if (at === 'PUT /api/v1/job/7/resume') return (m.resume(), send());
      if (at === 'DELETE /api/v1/job/7') return (m.stop(), send());
    } else {
      if (at === 'GET /server/info') return send({ result: { klippy_connected: true, klippy_state: 'ready' } });
      if (at === 'GET /printer/objects/query') {
        const state = { idle: 'standby', printing: 'printing', paused: 'paused', finished: 'complete', stopped: 'cancelled' }[m.state];
        return send({
          result: {
            status: {
              print_stats: { filename: m.file, state, print_duration: 60 },
              display_status: { progress: m.progress / 100 },
              extruder: { temperature: 200, target: 200 },
              heater_bed: { temperature: m.bed, target: 0 },
            },
          },
        });
      }
      if (at === 'POST /server/files/upload') {
        const f = await uploaded(req);
        files.set(f.name, f.gcode);
        return send({ result: 'ok' });
      }
      if (at === 'POST /printer/print/start') {
        const name = url.searchParams.get('filename') ?? '';
        m.start(name, files.get(name) ?? '');
        return send({ result: 'ok' });
      }
      if (at === 'POST /printer/print/pause') return (m.pause(), send({ result: 'ok' }));
      if (at === 'POST /printer/print/resume') return (m.resume(), send({ result: 'ok' }));
      if (at === 'POST /printer/print/cancel') return (m.stop(), send({ result: 'ok' }));
      if (at === 'POST /printer/gcode/script') {
        m.gcodeLines((JSON.parse((await readBody(req)).toString()) as { script: string }).script.split('\n'));
        return send({ result: 'ok' });
      }
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
    offline: (on) => {
      away = on;
    },
    cutNextUpload: () => {
      cut = true;
    },
    stall: (on) => {
      stalled = on;
    },
  };
}
