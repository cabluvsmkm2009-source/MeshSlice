import { afterEach, describe, expect, test } from 'bun:test';
import { ask, choose } from '../src/renderer/ask';
import { useStore } from '../src/renderer/store';

const three = () => choose({ title: 'Close?', text: '', action: 'Send to taskbar', other: { label: 'Close' }, cancel: 'Cancel' });
const shown = () => useStore.getState().question;

afterEach(() => useStore.setState({ question: null }));

describe('a question with three answers', () => {
  test('each button gives its own answer and closes the question', async () => {
    const keep = three();
    shown()?.answer(true);
    expect(await keep).toBe(true);
    const close = three();
    shown()?.other?.run();
    expect(await close).toBe('other');
    const cancel = three();
    shown()?.answer(false);
    expect(await cancel).toBe(false);
    expect(shown()).toBeNull();
  });

  test('a new question cancels the one before it and stays on screen', async () => {
    const first = three();
    const old = shown();
    const second = ask({ title: 'Second', text: '', action: 'Yes' });
    expect(await first).toBe(false);
    old?.other?.run();
    expect(shown()?.title).toBe('Second');
    shown()?.answer(true);
    expect(await second).toBe(true);
  });
});
