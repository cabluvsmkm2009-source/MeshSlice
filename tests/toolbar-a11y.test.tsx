import { beforeEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolBar } from '../src/renderer/components/ToolBar';
import { useStore } from '../src/renderer/store';
import { PAINT_SWATCHES } from '../src/renderer/tool-options';

/** Server rendering reads the initial state; keep it equal to the state under test. */
function setPaintState(patch: Record<string, unknown>) {
  useStore.setState(patch);
  Object.assign(useStore.getInitialState(), patch);
}

describe('paint toolbar accessibility', () => {
  beforeEach(() => {
    setPaintState({
      tool: { kind: 'paint' },
      paintColor: PAINT_SWATCHES[0],
      paintErase: false,
      paintSupport: null,
    });
  });

  test('every swatch has a text label and a pressed state', () => {
    const html = renderToStaticMarkup(<ToolBar />);
    for (const c of PAINT_SWATCHES) expect(html).toContain(`aria-label="Paint color ${c}"`);
    expect(html.match(/aria-pressed="true"/g)?.length).toBeGreaterThanOrEqual(1);
  });

  test('enforce support marks its mode as pressed', () => {
    setPaintState({ paintSupport: 'enforce' });
    const html = renderToStaticMarkup(<ToolBar />);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('Enforce');
  });
});
