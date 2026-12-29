// Turn a direct printer control into the G-code sent to OctoPrint or Moonraker.
import type { PrinterControl, PrinterKind } from '../shared/api';

export interface ControlGcodeResult {
  ok: boolean;
  commands?: string[];
  error?: string;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Check the control values and build the G-code lines. Pure. */
export function controlGcode(kind: PrinterKind, control: PrinterControl): ControlGcodeResult {
  if (!control || typeof control !== 'object') return { ok: false, error: 'Unknown printer control.' };
  if (kind === 'prusalink') {
    return {
      ok: false,
      error: 'PrusaLink does not offer direct G-code controls. Use pause, resume and cancel, or the printer display.',
    };
  }
  if (kind === 'bambu') {
    return { ok: false, error: 'Direct controls are not available for Bambu Lab printers. Use the printer screen or Bambu Studio.' };
  }
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  switch (control.type) {
    case 'temperature': {
      const max = control.heater === 'bed' ? 150 : 350;
      if (control.heater !== 'nozzle' && control.heater !== 'bed') return { ok: false, error: 'Unknown heater.' };
      if (!finite(control.target) || control.target < 0 || control.target > max) {
        return { ok: false, error: `The ${control.heater} temperature must be between 0 and ${max} °C.` };
      }
      const t = Math.round(control.target * 10) / 10;
      return { ok: true, commands: [control.heater === 'bed' ? `M140 S${t}` : `M104 S${t}`] };
    }
    case 'fan': {
      if (!finite(control.percent) || control.percent < 0 || control.percent > 100) {
        return { ok: false, error: 'The fan speed must be between 0 and 100 %.' };
      }
      if (control.percent === 0) return { ok: true, commands: ['M107'] };
      return { ok: true, commands: [`M106 S${Math.round((control.percent / 100) * 255)}`] };
    }
    case 'speed': {
      if (!finite(control.percent) || control.percent < 50 || control.percent > 300) {
        return { ok: false, error: 'The speed factor must be between 50 and 300 %.' };
      }
      return { ok: true, commands: [`M220 S${Math.round(control.percent)}`] };
    }
    case 'jog': {
      const axis = String(control.axis ?? '').toLowerCase();
      if (axis !== 'x' && axis !== 'y' && axis !== 'z') return { ok: false, error: 'Pick X, Y or Z for the move.' };
      if (!finite(control.distance) || Math.abs(control.distance) > 100 || control.distance === 0) {
        return { ok: false, error: 'The move distance must be between -100 and 100 mm, and not zero.' };
      }
      if (!finite(control.feed) || control.feed < 60 || control.feed > 20000) {
        return { ok: false, error: 'The move feed rate must be between 60 and 20000 mm/min.' };
      }
      return {
        ok: true,
        commands: ['G91', `G1 ${axis.toUpperCase()}${Math.round(control.distance * 100) / 100} F${Math.round(control.feed)}`, 'G90'],
      };
    }
    case 'home':
      return { ok: true, commands: ['G28'] };
    case 'motors-off':
      return { ok: true, commands: ['M84'] };
    case 'calibrate': {
      if (kind === 'moonraker') {
        if (control.target === 'pid-nozzle') {
          return { ok: true, commands: ['PID_CALIBRATE HEATER=extruder TARGET=210'] };
        }
        if (control.target === 'pid-bed') {
          return { ok: true, commands: ['PID_CALIBRATE HEATER=heater_bed TARGET=60'] };
        }
        if (control.target === 'bed-mesh') return { ok: true, commands: ['BED_MESH_CALIBRATE'] };
      } else {
        if (control.target === 'pid-nozzle') return { ok: true, commands: ['M303 E0 S210 C5'] };
        if (control.target === 'pid-bed') return { ok: true, commands: ['M303 E-1 S60 C5'] };
        if (control.target === 'bed-mesh') return { ok: true, commands: ['G29'] };
      }
      return { ok: false, error: `Unknown calibration: ${String((control as { target?: unknown }).target)}.` };
    }
    case 'firmware-restart':
      // Klipper has its own restart command. Marlin firmware uses M999.
      return { ok: true, commands: [kind === 'moonraker' ? 'FIRMWARE_RESTART' : 'M999'] };
    case 'emergency-stop':
      return { ok: true, commands: ['M112'] };
    default:
      return { ok: false, error: `Unknown printer control: ${cap(String((control as { type?: unknown }).type))}.` };
  }
}
