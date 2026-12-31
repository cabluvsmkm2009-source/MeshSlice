import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  bambuAction,
  bambuGcode,
  bambuNet,
  bambuPrint,
  bambuSnapshot,
  bambuStatus,
  mapBambuStatus,
  mergeReport,
  setBambuHost,
  syncBambuPrinters,
  testBambu,
} from '../electron/bambu';
import { buildGcode3mf } from '../electron/bambu-3mf';
import { CertPins } from '../electron/cert-pin';
import type { PrinterConfig } from '../src/shared/api';
import { BambuSim, unzip, type BambuSimOptions } from './sim/bambu-sim';
import { SimMachine } from './sim/machine';

const MODEL = 'Bambu Lab A1 0.4 nozzle';
const GCODE = `; filament: 1\n; printer_model = Bambu Lab A1\n; printer_settings_id = ${MODEL}\nG28\nG1 X1 E1\n`;
const saved = { ...bambuNet };
let sims: BambuSim[] = [];
let tempDirs: string[] = [];

async function setup(opts: BambuSimOptions = {}, cfg: Partial<PrinterConfig> = {}) {
  const machine = new SimMachine(MODEL);
  const sim = await new BambuSim(machine, opts).start();
  sims.push(sim);
  Object.assign(bambuNet, sim.ports, { startMs: 1500, replyMs: 700 });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-bambu-'));
  tempDirs.push(dir);
  const pinFile = path.join(dir, 'bambu-certs.json');
  const pins = new CertPins(pinFile);
  setBambuHost({ folder: path.join(dir, 'handoff'), openExternal: async () => undefined, pins });
  const printer: PrinterConfig = {
    id: `b${sims.length}`,
    name: 'A1',
    kind: 'bambu',
    url: '127.0.0.1',
    apiKey: sim.code,
    serial: sim.serial,
    model: MODEL,
    bambuMode: 'developer',
    ...cfg,
  };
  return { machine, sim, printer, pinFile, pins };
}

afterEach(async () => {
  syncBambuPrinters([]);
  setBambuHost(null);
  for (const s of sims) s.stop();
  sims = [];
  Object.assign(bambuNet, saved);
  for (const dir of tempDirs) await fs.rm(dir, { recursive: true, force: true });
  tempDirs = [];
});

describe('Bambu Lab printer', () => {
  test('connection test, status and live changes', async () => {
    const { machine, sim, printer } = await setup();
    expect(await testBambu(printer)).toMatchObject({ ok: true });
    expect(await bambuStatus(printer)).toMatchObject({ state: 'idle', nozzleTemp: 210, bedTemp: 60 });
    machine.start('cube.gcode', GCODE);
    machine.advance(30);
    await Bun.sleep(30);
    const st = await bambuStatus(printer);
    expect(st).toMatchObject({
      state: 'printing',
      fileName: 'cube',
      progress: 30,
      layer: 3,
      layers: 10,
      timeRemaining: 42 * 60,
      nozzleTemp: 210,
    });
    // One full report per connection: the P1 slows down when it is asked too often.
    expect(sim.pushalls).toBe(2);
  });

  test('wrong code, wrong serial number and missing fields give a clear reason', async () => {
    const { printer } = await setup();
    expect((await testBambu({ ...printer, apiKey: 'nope' })).error).toContain('access code');
    expect((await testBambu({ ...printer, serial: '' })).error).toContain('serial number');
    expect((await testBambu({ ...printer, serial: 'a/#' })).error).toContain('not valid');
    expect((await testBambu({ ...printer, apiKey: '' })).error).toContain('access code');
    bambuNet.mqtt = 1;
    expect(await bambuStatus({ ...printer, id: 'gone' })).toMatchObject({
      state: 'offline',
      error: expect.stringContaining('Could not reach'),
    });
  });

  test('a lost connection shows as offline, not as the last known state', async () => {
    const { sim, printer } = await setup();
    await bambuStatus(printer);
    sim.stop();
    await Bun.sleep(50);
    expect((await bambuStatus(printer)).state).toBe('offline');
  });

  test('a direct start uploads the file, then waits until the printer runs it', async () => {
    const { machine, sim, printer } = await setup({}, { bambuTray: '2' });
    expect(await bambuPrint(printer, 'My part, v2.gcode', GCODE)).toEqual({ ok: true });
    expect(machine.prints).toEqual(['My_part_v2.gcode']);
    expect(machine.mistakes).toEqual([]);
    expect(sim.commands[0]).toMatchObject({
      command: 'project_file',
      param: 'Metadata/plate_1.gcode',
      url: 'ftp:///My_part_v2.gcode.3mf',
      use_ams: true,
      ams_mapping: [2],
    });
    expect((await bambuPrint(printer, 'again', GCODE)).error).toContain('busy');
  });

  test('a cut upload, a refused start and a start error are failures', async () => {
    const cut = await setup({ cutUpload: 5 });
    expect((await bambuPrint(cut.printer, 'a', GCODE)).error).toContain('only part of the file');
    expect(cut.machine.prints).toEqual([]);
    const locked = await setup({ developer: false });
    expect((await bambuPrint(locked.printer, 'a', GCODE)).error).toContain('Developer Mode');
    const broken = await setup({ startError: 0x0300400c });
    expect((await bambuPrint(broken.printer, 'a', GCODE)).error).toContain('0300-400C');
  });

  test('a file for another printer, or for several filaments, is not sent', async () => {
    const { sim, printer } = await setup();
    expect((await bambuPrint(printer, 'a', GCODE.replaceAll('A1', 'X1 Carbon'))).error).toContain('sliced for');
    expect((await bambuPrint(printer, 'a', 'G28\n')).error).toContain('Bambu Lab profile');
    expect((await bambuPrint({ ...printer, model: '' }, 'a', GCODE)).error).toContain('printer model');
    expect((await bambuPrint(printer, 'a', GCODE.replace('filament: 1', 'filament: 1,2'))).error).toContain('more than one filament');
    expect(sim.commands).toEqual([]);
    expect(sim.files.size).toBe(0);
  });

  test('pause, resume and stop wait for the printer', async () => {
    const { machine, printer } = await setup();
    expect((await bambuAction(printer, 'pause')).error).toContain('no active print');
    machine.start('a.gcode', GCODE);
    await Bun.sleep(30);
    expect(await bambuAction(printer, 'pause')).toEqual({ ok: true });
    expect(machine.state).toBe('paused');
    expect(await bambuAction(printer, 'resume')).toEqual({ ok: true });
    expect(await bambuAction(printer, 'cancel')).toEqual({ ok: true });
    expect(machine.state).toBe('stopped');
    const locked = await setup({ developer: false });
    locked.machine.start('a.gcode', GCODE);
    expect((await bambuAction(locked.printer, 'pause')).error).toContain('Developer Mode');
  });

  test('clearing G-code goes out only while no print runs', async () => {
    const { machine, printer } = await setup();
    machine.bed = 25;
    expect(await bambuGcode(printer, ['G28', 'G1 Y250'])).toEqual({ ok: true });
    expect(machine.lines).toEqual(['G28', 'G1 Y250']);
    machine.start('a.gcode', GCODE);
    await Bun.sleep(30);
    expect((await bambuGcode(printer, ['G28'])).ok).toBe(false);
    expect(machine.lines.length).toBe(2);
  });

  test('Bambu Connect gets a file and the app says a person has to start it', async () => {
    const { sim, printer, pins } = await setup();
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'meshslice-bc-'));
    const opened: string[] = [];
    setBambuHost({ folder, openExternal: async (u) => void opened.push(u), pins });
    expect(await bambuPrint({ ...printer, bambuMode: 'connect' }, 'My part.gcode', GCODE)).toEqual({ ok: true, handedOff: true });
    const url = new URL(opened[0]);
    expect(url.protocol).toBe('bambu-connect:');
    const file = url.searchParams.get('path')!;
    expect(unzip(await fs.readFile(file))['Metadata/plate_1.gcode'].toString()).toBe(GCODE);
    expect(url.searchParams.get('name')).toBe('My_part');
    expect(sim.commands).toEqual([]);
    await fs.rm(folder, { recursive: true });
  });

  test('camera pictures come from the A1 and P1 port only', async () => {
    const { sim, printer } = await setup();
    expect(await bambuSnapshot(printer)).toEqual({ ok: true, dataUrl: `data:image/jpeg;base64,${sim.jpeg.toString('base64')}` });
    expect((await bambuSnapshot({ ...printer, apiKey: 'no' })).ok).toBe(false);
    expect((await bambuSnapshot({ ...printer, model: 'Bambu Lab X1 Carbon 0.4 nozzle' })).error).toContain('Webcam URL');
  });

  test('a changed printer certificate stops MQTT before credentials are sent', async () => {
    const { printer, pinFile } = await setup();
    expect(await testBambu(printer)).toMatchObject({ ok: true });
    const data = JSON.parse(await fs.readFile(pinFile, 'utf8'));
    data[`bambu:${printer.id}:mqtt`] = '00'.repeat(32);
    await fs.writeFile(pinFile, JSON.stringify(data));
    const res = await testBambu(printer);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('secure connection');
  });

  test('a changed certificate stops the camera and the file upload too', async () => {
    const { machine, sim, printer, pinFile } = await setup();
    expect((await bambuSnapshot(printer)).ok).toBe(true);
    expect(await bambuPrint(printer, 'My part, v2.gcode', GCODE)).toEqual({ ok: true });
    machine.advance(100);
    await Bun.sleep(30);
    sim.files.clear();
    const data = JSON.parse(await fs.readFile(pinFile, 'utf8'));
    data[`bambu:${printer.id}:camera`] = '00'.repeat(32);
    data[`bambu:${printer.id}:ftps`] = '00'.repeat(32);
    await fs.writeFile(pinFile, JSON.stringify(data));
    const camera = await bambuSnapshot(printer);
    expect(camera.ok).toBe(false);
    expect(camera.error).toContain('secure connection');
    const upload = await bambuPrint(printer, 'second.gcode', GCODE);
    expect(upload.ok).toBe(false);
    expect(upload.error).toContain('secure connection');
    expect(sim.files.size).toBe(0);
  });

  test('a stopped print is not a finished one, and an old error does not stay', () => {
    expect(mapBambuStatus({ gcode_state: 'FAILED', mc_percent: 100, print_error: 0x0300400c })).toMatchObject({
      state: 'idle',
      progress: 98,
    });
    expect(mapBambuStatus({ gcode_state: 'FAILED' }).error).toBeUndefined();
    expect(mapBambuStatus({ gcode_state: 'PREPARE', mc_percent: 100 })).toMatchObject({ state: 'printing', progress: 0 });
    expect(mapBambuStatus({ gcode_state: 'PAUSE', mc_percent: 5, print_error: 0x0300400c }).error).toContain('0300-400C');
    expect(mapBambuStatus({})).toMatchObject({ busy: true });
  });

  test('partial reports keep older values, and AMS slots are read', () => {
    const full = { gcode_state: 'IDLE', a: { b: 1, c: 2 } };
    expect(mergeReport(full, { a: { c: 3 } })).toEqual({ gcode_state: 'IDLE', a: { b: 1, c: 3 } });
    const ams = {
      ams: [
        {
          id: '0',
          tray: [
            { id: '0' },
            { id: '1', tray_type: 'PETG', tray_color: 'FF6A13FF', remain: 80 },
            { id: '2', tray_type: 'PLA', tray_color: '000000FF', remain: -1 },
          ],
        },
      ],
    };
    expect(mapBambuStatus({ gcode_state: 'IDLE', ams }).slots).toEqual([
      { slot: 1, material: 'PETG', colorHex: 'FF6A13', leftPercent: 80 },
      { slot: 2, material: 'PLA', colorHex: '000000', leftPercent: null },
    ]);
  });

  test('the 3MF holds the G-code, its checksum and safe names', () => {
    const files = unzip(buildGcode3mf('a<b>&"c', GCODE));
    expect(files['Metadata/plate_1.gcode'].toString()).toBe(GCODE);
    expect(files['Metadata/plate_1.gcode.md5'].toString()).toBe(createHash('md5').update(GCODE).digest('hex').toUpperCase());
    expect(files['3D/3dmodel.model'].toString()).not.toContain('a<b>');
    expect(Object.keys(files)).toContain('Metadata/slice_info.config');
  });
});
