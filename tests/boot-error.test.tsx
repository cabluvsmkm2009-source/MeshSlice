import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { BootError } from '../src/renderer/components/BootError';

describe('boot screen', () => {
  test('a startup error is shown as text, not HTML', () => {
    const html = renderToStaticMarkup(<BootError error={new Error('<script>alert(1)</script>')} />);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('MeshSlice Studio could not start');
  });

  test('index.html shows a loading message before the app mounts', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    expect(html).toContain('Loading MeshSlice Studio');
    expect(html).toContain('role="status"');
  });
});
