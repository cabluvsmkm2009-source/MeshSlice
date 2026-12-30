// Which printer a G-code file was sliced for, and whether a printer may run it.
// G-code for another machine can drive the nozzle into the bed or the frame, so an
// automatic start needs a known match. Pure functions, so the rules can be tested.
import type { PrinterConfig } from '../shared/api';

const STAMP = 'sliced_for';

function configValue(gcode: string, key: string): string {
  const m = new RegExp(`^;[ \\t]*${key}[ \\t]*=[ \\t]*(.*)$`, 'm').exec(gcode);
  return m ? m[1].trim().replace(/^"|"$/g, '') : '';
}

/** Printer the G-code was made for, for example "Bambu Lab A1 0.4 nozzle". Empty when the file does not say. */
export function gcodeMachine(gcode: string): string {
  const stamp = configValue(gcode, STAMP);
  if (stamp) return stamp;
  // Slicers leave printer_model empty for a printer that is not one of their own profiles.
  const model = configValue(gcode, 'printer_model');
  if (!model) return '';
  return configValue(gcode, 'printer_settings_id') || model;
}

/** Add the printer name to G-code that does not name one. */
export function stampMachine(gcode: string, machine: string): string {
  const name = machine.replace(/\s+/g, ' ').trim();
  if (!name || gcodeMachine(gcode)) return gcode;
  return `${gcode}${gcode.endsWith('\n') ? '' : '\n'}; ${STAMP} = ${name}\n`;
}

/** Number of filaments the G-code uses. Orca and Bambu Studio list them as "; filament: 1,2". */
export function gcodeFilaments(gcode: string): number[] {
  const m = /^; filament:\s*([\d, ]+)$/m.exec(gcode.slice(0, 4000));
  if (!m) return [1];
  const list = [
    ...new Set(
      m[1]
        .split(',')
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isInteger(n) && n > 0),
    ),
  ];
  return list.length > 0 ? list : [1];
}

/** File name as Bambu Lab printers show it, so a print started from Bambu Connect can be recognized. */
export function bambuJobName(fileName: string): string {
  return (
    fileName
      .replace(/^.*[\\/]/, '')
      .replace(/(\.gcode)?(\.3mf)?$/i, '')
      .replace(/[^\w.-]+/g, '_')
      .slice(0, 80) || 'meshslice'
  );
}

/** True when a printer clearly shows another file than the one that was sent. Short or missing names say nothing. */
export function isOtherFile(sent: string, shown: string): boolean {
  if (!shown.trim() || shown.includes('~')) return false;
  const a = bambuJobName(sent).toLowerCase();
  const b = bambuJobName(shown).toLowerCase();
  return !a.startsWith(b) && !b.startsWith(a);
}

function norm(name: string | undefined): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isBambuMachine(name: string | undefined): boolean {
  return norm(name).startsWith('bambu lab ');
}

export function sameMachine(a: string | undefined, b: string | undefined): boolean {
  return norm(a) !== '' && norm(a) === norm(b);
}

/**
 * Reason why a printer must not run this G-code, or '' when it may.
 * anyPrinter: the job names no printer, so nobody checked the match. Then both sides must be known.
 */
export function machineProblem(
  madeFor: string | undefined,
  printer: Pick<PrinterConfig, 'name' | 'kind' | 'model'>,
  anyPrinter = false,
): string {
  const made = String(madeFor ?? '').trim();
  const model = String(printer.model ?? '').trim();
  if (made && model && !sameMachine(made, model)) return `This file was sliced for ${made}, but ${printer.name} is a ${model}.`;
  if (printer.kind === 'bambu') {
    if (!model) return `Set the printer model of ${printer.name} in its settings first.`;
    if (!made) return `${printer.name} needs a file sliced with its Bambu Lab profile.`;
  } else if (isBambuMachine(made) && !model) {
    return `This file was sliced for ${made}. Set the printer model of ${printer.name} if that is what it is.`;
  }
  if (anyPrinter && !model) return `Set the printer model of ${printer.name} so MeshSlice Studio can match files to it.`;
  if (anyPrinter && !made) return 'This file does not say which printer it was sliced for. Pick a printer for it.';
  return '';
}
