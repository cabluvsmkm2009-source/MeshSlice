// Printer form fields for the model, Bambu Lab, camera checks and bed clearing.
import { useStore } from '../store';
import type { PrinterConfig, PrinterKind } from '../../shared/api';
import { DEFAULT_CLEAR_BED_C, DEFAULT_CLEAR_WAIT_S, clearingProblem } from '../../core/bedClearing';
import { isBambuMachine } from '../../core/machineMatch';
import { allPrinterPresets } from '../../core/presets';

export const KIND_LABEL: Record<PrinterKind, string> = {
  octoprint: 'OctoPrint',
  moonraker: 'Klipper (Moonraker)',
  prusalink: 'PrusaLink',
  bambu: 'Bambu Lab',
};

export type PrinterExtraValues = Pick<
  PrinterConfig,
  'model' | 'serial' | 'bambuMode' | 'bambuTray' | 'failureWatch' | 'autoClear' | 'clearGcode' | 'clearBedTemp' | 'clearWaitSec'
>;

export function extrasOf(p: PrinterConfig): PrinterExtraValues {
  const { model, serial, bambuMode, bambuTray, failureWatch, autoClear, clearGcode, clearBedTemp, clearWaitSec } = p;
  return { model, serial, bambuMode, bambuTray, failureWatch, autoClear, clearGcode, clearBedTemp, clearWaitSec };
}

/** The fields that count for this kind of printer, without empty ones. */
export function extrasToConfig(kind: PrinterKind, v: PrinterExtraValues): Partial<PrinterConfig> {
  return {
    ...(v.model?.trim() ? { model: v.model.trim() } : {}),
    ...(v.failureWatch ? { failureWatch: true } : {}),
    ...(v.autoClear
      ? {
          autoClear: v.autoClear,
          clearGcode: v.clearGcode ?? '',
          clearBedTemp: v.clearBedTemp ?? DEFAULT_CLEAR_BED_C,
          clearWaitSec: v.clearWaitSec ?? DEFAULT_CLEAR_WAIT_S,
        }
      : {}),
    ...(kind === 'bambu'
      ? { serial: v.serial?.trim() ?? '', bambuMode: v.bambuMode ?? 'connect', bambuTray: v.bambuTray ?? 'external' }
      : {}),
  };
}

/** Reason why the form cannot be saved, or ''. */
export function extrasProblem(kind: PrinterKind, apiKey: string, v: PrinterExtraValues): string {
  if (kind === 'bambu') {
    if (!v.model?.trim()) return 'Add the printer model, for example Bambu Lab A1 0.4 nozzle.';
    if (!v.serial?.trim()) return 'Add the serial number of the printer.';
    if (!apiKey.trim()) return 'Add the LAN access code of the printer.';
  }
  return clearingProblem({ kind, autoClear: v.autoClear, clearGcode: v.clearGcode, bambuMode: v.bambuMode });
}

export function PrinterExtras({
  kind,
  value,
  onChange,
}: {
  kind: PrinterKind;
  value: PrinterExtraValues;
  onChange: (patch: PrinterExtraValues) => void;
}) {
  const orcaPrinters = useStore((s) => s.orcaPrinters);
  const loadOrcaPrinters = useStore((s) => s.loadOrcaPrinters);
  const orcaMachine = useStore((s) => s.settings.orcaMachine);
  const userPresets = useStore((s) => s.userPrinterPresets);
  const bambu = kind === 'bambu';
  const names = [orcaMachine, ...(orcaPrinters ?? []).map((p) => p.name), ...allPrinterPresets(userPresets).map((p) => p.label)];
  const models = [...new Set(names.filter((n): n is string => !!n && (!bambu || isBambuMachine(n))))];

  return (
    <>
      <div className="field wide">
        <span className="field-label">Printer model{bambu ? '' : ' (optional)'}</span>
        <div className="field-input">
          <input
            type="text"
            list="printer-models"
            value={value.model ?? ''}
            placeholder={bambu ? 'Bambu Lab A1 0.4 nozzle' : 'The printer name you slice for'}
            onFocus={() => void loadOrcaPrinters()}
            onChange={(e) => onChange({ model: e.target.value })}
          />
          <datalist id="printer-models">
            {models.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </div>
        <span className="muted small">
          Files sliced for another model are not sent to this printer. The queue needs the model to pick this printer for
          a job marked Any idle printer.
        </span>
      </div>

      {bambu && (
        <>
          <div className="field">
            <span className="field-label">Serial number</span>
            <div className="field-input">
              <input
                type="text"
                value={value.serial ?? ''}
                placeholder="From the device page on the printer"
                onChange={(e) => onChange({ serial: e.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <span className="field-label">Start prints with</span>
            <select
              value={value.bambuMode ?? 'connect'}
              onChange={(e) => onChange({ bambuMode: e.target.value === 'developer' ? 'developer' : 'connect' })}
            >
              <option value="connect">Bambu Connect</option>
              <option value="developer">MeshSlice Studio (Developer Mode)</option>
            </select>
          </div>
          <div className="field wide">
            <span className="muted small">
              {value.bambuMode === 'developer'
                ? 'MeshSlice Studio starts the print itself. This needs LAN Only Mode and Developer Mode, two switches on the printer screen. They turn off the Bambu cloud and the Handy app for this printer, and anyone on your network with the access code can control it.'
                : 'MeshSlice Studio opens the file in the Bambu Connect app, and you start it there. The queue cannot start jobs on this printer by itself. Pause and stop from here may need Developer Mode.'}
            </span>
          </div>
          {value.bambuMode === 'developer' && (
            <div className="field">
              <span className="field-label">Filament from</span>
              <select
                value={value.bambuTray ?? 'external'}
                onChange={(e) => onChange({ bambuTray: e.target.value as PrinterConfig['bambuTray'] })}
              >
                <option value="external">External spool</option>
                {(['0', '1', '2', '3'] as const).map((t) => (
                  <option key={t} value={t}>
                    AMS slot {Number(t) + 1}
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
      )}

      <div className="field wide">
        <span className="field-label">Failed print check</span>
        <label className="small">
          <input
            type="checkbox"
            checked={value.failureWatch === true}
            onChange={(e) => onChange({ failureWatch: e.target.checked })}
          />{' '}
          Watch the camera and pause a print that looks failed
        </label>
        {value.failureWatch && <FailureModelBox />}
      </div>

      <div className="field wide">
        <span className="field-label">Automatic bed clearing</span>
        <select
          value={value.autoClear ?? ''}
          onChange={(e) => onChange({ autoClear: (e.target.value || undefined) as PrinterConfig['autoClear'] })}
        >
          <option value="">Off: I clear the bed myself</option>
          <option value="file">The end G-code of my files clears the bed</option>
          {kind !== 'prusalink' && <option value="gcode">Send G-code after each finished print</option>}
        </select>
        {value.autoClear && (
          <div className="print-result err">
            Only for a printer with hardware that takes the print off, such as a belt, a plate changer or a push-off kit.
            MeshSlice Studio does not check that the bed is really empty. If a part stays, the next print runs into it.
          </div>
        )}
      </div>
      {value.autoClear === 'gcode' && (
        <>
          <div className="field wide">
            <span className="field-label">Clearing G-code</span>
            <textarea
              rows={5}
              value={value.clearGcode ?? ''}
              placeholder="From the maker of your bed clearing hardware"
              onChange={(e) => onChange({ clearGcode: e.target.value })}
            />
          </div>
          <div className="field">
            <span className="field-label">Send when the bed is below (°C)</span>
            <div className="field-input">
              <input
                type="number"
                min={0}
                max={120}
                value={value.clearBedTemp ?? DEFAULT_CLEAR_BED_C}
                onChange={(e) => onChange({ clearBedTemp: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })}
              />
            </div>
          </div>
          <div className="field">
            <span className="field-label">Then wait (seconds)</span>
            <div className="field-input">
              <input
                type="number"
                min={0}
                max={3600}
                value={value.clearWaitSec ?? DEFAULT_CLEAR_WAIT_S}
                onChange={(e) => onChange({ clearWaitSec: Math.max(0, Math.min(3600, Number(e.target.value) || 0)) })}
              />
            </div>
          </div>
        </>
      )}
    </>
  );
}

/** Download, state and license of the failure detection model. */
function FailureModelBox() {
  const model = useStore((s) => s.failureModel);
  const part = useStore((s) => s.failureModelPart);
  const download = useStore((s) => s.downloadFailureModel);
  const remove = useStore((s) => s.deleteFailureModel);
  const mb = model ? Math.round(model.sizeBytes / 1_000_000) : 0;
  return (
    <>
      <span className="muted small">
        A camera picture is checked on this computer every 10 seconds while a print runs. It finds loose, stringy filament
        best. It misses some failures and can pause a good print, so do not rely on it for safety.
      </span>
      {model && (
        <div className="print-actions">
          {part !== null ? (
            <span className="small">Downloading the model: {Math.round(part * 100)} %</span>
          ) : model.installed ? (
            <>
              <span className="small">✓ The detection model is installed.</span>
              <button className="btn small" onClick={() => void remove()}>
                Delete it ({mb} MB)
              </button>
            </>
          ) : (
            <button className="btn small" onClick={() => void download()}>
              Download the detection model ({mb} MB)
            </button>
          )}
          <span className="muted small">
            Made by the Obico project, license AGPL-3.0,{' '}
            <a href="https://github.com/TheSpaghettiDetective/obico-server" target="_blank" rel="noreferrer">
              source
            </a>
            .
          </span>
        </div>
      )}
    </>
  );
}
