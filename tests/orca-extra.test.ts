import { describe, expect, test } from 'bun:test';
import { applyExtra, extraKind, extraLabel, extraPart, ignoredExtra, readConfigBlock, sanitizeExtra } from '../src/core/orcaExtra';
import { sanitizeSettings } from '../src/core/project';
import { DEFAULT_SETTINGS } from '../src/core/types';
import { ownOrcaKeys } from '../electron/orca-settings';
import { isChanged, settingsAsPicked } from '../src/renderer/setting-changes';

describe('OrcaSlicer settings without a control of their own', () => {
  test('a project cannot set anything that starts a program, reads a file or moves the result', () => {
    const bad = {
      post_process: '/bin/sh -c "touch /tmp/x"',
      slicing_pipeline_plugin: 'x',
      print_plugin_config_overrides: 'x',
      bed_custom_model: '/etc/passwd',
      filename_format: '../../x.gcode',
      gcode_skip_config_block: '1',
      inherits: 'x',
      type: 'machine',
      __proto__x: '1',
      'a b': '1',
      detect_thin_wall: 1,
    };
    expect(sanitizeExtra(bad)).toEqual({});
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, orcaExtra: { ...bad, wall_direction: 'cw' } }).orcaExtra).toEqual({
      wall_direction: 'cw',
    });
    const out = applyExtra({ machine: {}, process: {}, filaments: [{}] }, bad);
    expect(out).toEqual({ machine: {}, process: {}, filaments: [{}] });
  });

  test('a value goes into every file that has the setting, else into the process file', () => {
    const p = { machine: { z: 1 }, process: { a: 1 }, filaments: [{ fan: 1 }, { fan: 1 }] };
    const out = applyExtra(p, { z: '2', fan: '3', fresh: '4' });
    expect(out).toEqual({ machine: { z: '2' }, process: { a: 1, fresh: '4' }, filaments: [{ fan: '3' }, { fan: '3' }] });
    expect(p.machine.z).toBe(1);
  });

  test('the settings block is read, and values OrcaSlicer dropped are named', () => {
    const gcode =
      'G1 X1\n; CONFIG_BLOCK_START\n; wall_direction = ccw\n; fan = 0.1,0.1\n; layer_change_gcode = M1\\nM2\n; empty = \n; CONFIG_BLOCK_END\n';
    const used = readConfigBlock(gcode);
    expect(used).toEqual({ wall_direction: 'ccw', fan: '0.1,0.1', layer_change_gcode: 'M1\\nM2', empty: '' });
    expect(ignoredExtra({ wall_direction: 'sideways', fan: '0.10', layer_change_gcode: 'M1\nM2', gone: '1' }, used)).toEqual([
      'wall_direction',
      'gone',
    ]);
    expect(ignoredExtra({ gone: '1' }, {})).toEqual([]);
  });

  test('names, groups and controls', () => {
    expect(extraLabel('layer_change_gcode')).toBe('Layer change G-code');
    expect(extraPart('outer_wall_acceleration')).toBe('speed');
    expect(extraPart('detect_thin_wall')).toBe('strength');
    expect(extraPart('tree_support_tip_diameter')).toBe('support');
    expect(extraKind('detect_thin_wall', '0').kind).toBe('switch');
    expect(extraKind('wall_direction', 'ccw')).toEqual({ kind: 'choice', options: ['ccw', 'cw'] });
    expect(extraKind('skirt_height', '1').kind).toBe('number');
    expect(extraKind('infill_anchor', '400%').kind).toBe('text');
  });

  test('a setting with its own control is not listed again, but its parts are', () => {
    const own = ownOrcaKeys();
    for (const k of ['layer_height', 'wall_loops', 'seam_position', 'ironing_flow', 'brim_width', 'raft_layers', 'line_width', 'brim_type'])
      expect(own.has(k)).toBe(true);
    for (const k of ['outer_wall_line_width', 'outer_wall_acceleration', 'detect_thin_wall', 'nozzle_temperature_initial_layer'])
      expect(own.has(k)).toBe(false);
  });
});

test('a setting counts as changed against the picked presets, not only the defaults', () => {
  const st = {
    settings: { ...DEFAULT_SETTINGS, nozzleTemp: 240 },
    printerPreset: '',
    materialPreset: 'mine',
    userPrinterPresets: [],
    userMaterialPresets: [{ id: 'mine', label: 'Mine', patch: { nozzleTemp: 240 } }],
  };
  expect(settingsAsPicked(st).nozzleTemp).toBe(240);
  expect(isChanged(st, 'nozzleTemp')).toBe(false);
  expect(isChanged({ ...st, settings: { ...st.settings, layerHeight: 0.1 } }, 'layerHeight')).toBe(true);
  const picked = { ...st, settings: { ...st.settings, orcaBase: JSON.stringify({ settings: { layerHeight: 0.12 }, origin: [0, 0] }) } };
  expect(settingsAsPicked(picked).layerHeight).toBe(0.12);
});
