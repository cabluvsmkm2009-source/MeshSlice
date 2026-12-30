// Download OrcaSlicer's own printer, filament and process profiles, one small file at a time, from the
// source code of the pinned OrcaSlicer release. Files are kept in the MeshSlice data folder.
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  firstText,
  fitsPrinter,
  mergeProfiles,
  pickablePrinters,
  type OrcaPrinterEntry,
  type OrcaPrinterOptions,
  type OrcaProfile,
  type OrcaProfileSet,
} from '../src/core/orcaCatalog';

/** Commit of the OrcaSlicer 2.5.4 release tag. A commit cannot change, unlike a tag. */
const COMMIT = '74449c731fb5ebcbb13dd950aa2016feef83a76c';
const BASE = `https://raw.githubusercontent.com/OrcaSlicer/OrcaSlicer/${COMMIT}/resources/profiles/`;
const LIBRARY = 'OrcaFilamentLibrary';
const LIBRARY_FILAMENTS = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU'].map((t) => `Generic ${t} @System`);

/** Vendor folders of that release that hold printers. */
export const ORCA_VENDORS = [
  'Afinia',
  'Anker',
  'Anycubic',
  'Artillery',
  'BBL',
  'BIQU',
  'BenFab',
  'Blocks',
  'CONSTRUCT3D',
  'Chuanying',
  'Co Print',
  'CoLiDo',
  'Comgrow',
  'Creality',
  'Cubicon',
  'Custom',
  'DeltaMaker',
  'Dremel',
  'Elegoo',
  'Eryone',
  'FELIX Printers',
  'FLSun',
  'Flashforge',
  'FlyingBear',
  'Folgertech',
  'Geeetech',
  'Ginger Additive',
  'Goofoo',
  'IdeaFormer',
  'InfiMech',
  'Kingroon',
  'LH',
  'LONGER',
  'Lulzbot',
  'M3D',
  'MagicMaker',
  'Mellow',
  'Meltingplot',
  'OpenEYE',
  'OrcaArena',
  'Peopoly',
  'Phrozen',
  'Positron3D',
  'Pragostroj',
  'Printcepts',
  'Prusa',
  'Qidi',
  'RH3D',
  'Raise3D',
  'Ratrig',
  'RolohaunDesign',
  'SecKit',
  'SeeMeCNC',
  'Snapmaker',
  'Sovol',
  'Tiertime',
  'Tronxy',
  'TwoTrees',
  'UltiMaker',
  'Vivedino',
  'Volumic',
  'Voron',
  'Voxelab',
  'Vzbot',
  'WEMAKE3D',
  'Wanhao',
  'Wanhao France',
  'WonderMaker',
  'Z-Bolt',
  'iQ',
  're3D',
];

/** Plate names OrcaSlicer knows. */
const PLATES = ['Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Textured PEI Plate', 'Textured Cool Plate', 'Supertack Plate'];

type Kind = 'machine' | 'process' | 'filament';
interface VendorIndex {
  [list: string]: { name?: string; sub_path?: string }[] | unknown;
}

export type FetchText = (url: string) => Promise<string>;

const fetchText: FetchText = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`OrcaSlicer profile download failed (HTTP ${res.status}).`);
  return res.text();
};

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export class OrcaProfiles {
  private memory = new Map<string, Promise<OrcaProfile>>();

  constructor(
    private readonly userDataDir: string,
    private readonly load: FetchText = fetchText,
  ) {}

  /** One JSON file of the profile folder, from memory, the data folder or the internet. */
  private file(rel: string): Promise<OrcaProfile> {
    const parts = rel.split('/');
    if (parts.some((p) => !p || p === '.' || p === '..' || /[\\:\0]/.test(p)) || !rel.endsWith('.json')) {
      return Promise.reject(new Error('Bad OrcaSlicer profile path.'));
    }
    const known = this.memory.get(rel);
    if (known) return known;
    const job = (async () => {
      const local = path.join(this.userDataDir, 'slicers', 'orca-profiles', COMMIT.slice(0, 12), ...parts);
      try {
        return JSON.parse(await fs.readFile(local, 'utf8')) as OrcaProfile;
      } catch {
        // Not stored yet, or damaged: download it.
      }
      const text = await this.load(BASE + parts.map(encodeURIComponent).join('/'));
      const json = JSON.parse(text) as OrcaProfile;
      await fs.mkdir(path.dirname(local), { recursive: true });
      const tmp = `${local}.${process.pid}.${Math.random().toString(36).slice(2)}`;
      await fs.writeFile(tmp, text, 'utf8');
      await fs.rename(tmp, local);
      return json;
    })();
    this.memory.set(rel, job);
    job.catch(() => this.memory.delete(rel));
    return job;
  }

  private async subPath(vendor: string, kind: Kind | 'machine_model', name: string): Promise<string | null> {
    const list = ((await this.file(`${vendor}.json`)) as VendorIndex)[`${kind}_list`];
    const hit = Array.isArray(list) ? list.find((e) => e?.name === name) : undefined;
    return hit?.sub_path ? `${vendor}/${hit.sub_path}` : null;
  }

  /** A profile with all of its parents merged in. Filaments can build on the shared filament library. */
  async resolve(vendor: string, kind: Kind, name: string): Promise<OrcaProfile> {
    const chain: OrcaProfile[] = [];
    let from = vendor;
    let next = name;
    for (let depth = 0; next && depth < 20; depth++) {
      let rel = await this.subPath(from, kind, next);
      if (!rel && kind === 'filament' && from !== LIBRARY) {
        rel = await this.subPath(LIBRARY, kind, next);
        if (rel) from = LIBRARY;
      }
      if (!rel) throw new Error(`OrcaSlicer has no ${kind} profile "${next}".`);
      const own = await this.file(rel);
      const parts: OrcaProfile[] = [];
      for (const inc of Array.isArray(own.include) ? own.include.map(String) : []) {
        const incRel = await this.subPath(from, kind, inc);
        if (incRel) parts.push(await this.file(incRel));
      }
      chain.unshift(...parts, own);
      next = firstText(own.inherits);
    }
    const merged = mergeProfiles(chain);
    merged.name = name;
    return merged;
  }

  /** Every printer profile of the release. A vendor that cannot be read is left out unless all fail. */
  async printers(): Promise<OrcaPrinterEntry[]> {
    let lastError: unknown = null;
    const lists = await mapLimit(ORCA_VENDORS, 12, async (vendor) => {
      try {
        return pickablePrinters(vendor, await this.file(`${vendor}.json`));
      } catch (err) {
        lastError = err;
        return [];
      }
    });
    const all = lists.flat();
    if (all.length === 0) {
      throw new Error(
        `The OrcaSlicer printer list could not be downloaded. Check the internet connection. ${lastError instanceof Error ? lastError.message : ''}`.trim(),
      );
    }
    return all;
  }

  /** Process and filament profiles for one printer. */
  async options(vendor: string, printer: string): Promise<OrcaPrinterOptions> {
    const machine = await this.resolve(vendor, 'machine', printer);
    const index = (await this.file(`${vendor}.json`)) as VendorIndex;
    const defaultProcess = firstText(machine.default_print_profile);
    const defaultFilament = firstText(machine.default_filament_profile);

    // "0.20mm Standard @Creality Ender3V2": the text after @ names the printer family.
    const family = (/@(.+)$/.exec(defaultProcess)?.[1] ?? '').replace(/\s*\(?\d+(\.\d+)?\s*nozzle\)?.*$/i, '').trim();
    const allProcesses = (Array.isArray(index.process_list) ? index.process_list : []).map((e: { name?: string }) => String(e.name ?? ''));
    const candidates = new Set([defaultProcess, ...allProcesses.filter((n) => family && n.includes(`@${family}`))]);
    const model = firstText(machine.printer_model);
    const modelPath = model ? await this.subPath(vendor, 'machine_model', model) : null;
    const materials = modelPath ? firstText((await this.file(modelPath)).default_materials).split(';') : [];
    const filamentNames = new Set([defaultFilament, ...materials.map((m) => m.trim()), ...LIBRARY_FILAMENTS]);

    const keep = async (kind: 'process' | 'filament', names: Set<string>) => {
      const list = [...names].filter(Boolean);
      const ok = await mapLimit(list, 12, async (n) => {
        try {
          return fitsPrinter(await this.resolve(vendor, kind, n), printer);
        } catch {
          return false;
        }
      });
      return list.filter((_, i) => ok[i]);
    };
    const [processes, filaments] = await Promise.all([keep('process', candidates), keep('filament', filamentNames)]);
    if (processes.length === 0) throw new Error(`OrcaSlicer has no process profile for ${printer}.`);
    if (filaments.length === 0) throw new Error(`OrcaSlicer has no filament profile for ${printer}.`);
    processes.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return {
      processes,
      filaments,
      defaultProcess: processes.includes(defaultProcess) ? defaultProcess : processes[0],
      defaultFilament: filaments.includes(defaultFilament) ? defaultFilament : filaments[0],
    };
  }

  async set(vendor: string, printer: string, process: string, filament: string): Promise<OrcaProfileSet> {
    const [machine, proc, fil] = await Promise.all([
      this.resolve(vendor, 'machine', printer),
      this.resolve(vendor, 'process', process),
      this.resolve(vendor, 'filament', filament),
    ]);
    if (!fitsPrinter(proc, printer)) throw new Error(`The profile "${process}" is not made for ${printer}.`);
    if (!fitsPrinter(fil, printer)) throw new Error(`The filament "${filament}" is not made for ${printer}.`);
    // Without a plate type Orca assumes a cool plate. Use the printer's own default, else the heated one.
    const model = firstText(machine.printer_model);
    const modelPath = model ? await this.subPath(vendor, 'machine_model', model) : null;
    const plate = firstText(machine.default_bed_type) || (modelPath ? firstText((await this.file(modelPath)).default_bed_type) : '');
    return { machine, process: { ...proc, curr_bed_type: PLATES.includes(plate) ? plate : 'High Temp Plate' }, filament: fil };
  }
}

const byFolder = new Map<string, OrcaProfiles>();

/** One shared profile store for each data folder, so files stay in memory between slices. */
export function orcaProfilesFor(userDataDir: string): OrcaProfiles {
  let p = byFolder.get(userDataDir);
  if (!p) byFolder.set(userDataDir, (p = new OrcaProfiles(userDataDir)));
  return p;
}
