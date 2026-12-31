import { beforeEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PhoneInfo } from '../src/shared/api';
import { PhonePanel } from '../src/renderer/components/PhonePanel';
import { useStore } from '../src/renderer/store';

/** Server rendering reads the initial state; keep it equal to the state under test. */
function setPhone(phone: PhoneInfo) {
  useStore.setState({ phone });
  Object.assign(useStore.getInitialState(), { phone });
}

describe('phone panel', () => {
  beforeEach(() => {
    setPhone({ on: true, links: [], lanAllowed: false, error: 'Phone view uses Tailscale only.' });
  });

  test('an unencrypted form needs an explicit opt-in', () => {
    const html = renderToStaticMarkup(<PhonePanel />);
    expect(html).toContain('Allow unencrypted link on this network');
    expect(html).not.toContain('http://192.168.');
  });

  test('an allowed home-network link shows the warning and a way back', () => {
    setPhone({ on: true, links: ['http://192.168.1.20:8787/#test-key'], lanAllowed: true });
    const html = renderToStaticMarkup(<PhonePanel />);
    expect(html).toContain('not encrypted');
    expect(html).toContain('Use Tailscale only');
    expect(html).toContain('192.168.1.20');
  });
});
