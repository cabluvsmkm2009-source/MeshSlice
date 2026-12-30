// One question at a time inside the app, in place of the system's own pop-ups.
import { useStore } from './store';

export interface Question {
  title: string;
  text: string;
  /** What the button does, in its own words, such as "Delete spool". */
  action: string;
  /** For something that stops a print or cannot be undone. */
  danger?: boolean;
  /** Something to know, not to choose: only one button. */
  info?: boolean;
  /** Label of the "no" button. "Go back" when not set. */
  cancel?: string;
  /** A second choice that is neither yes nor no, such as "Close" beside "Send to taskbar". */
  other?: { label: string; danger?: boolean; run: () => void };
  answer: (yes: boolean) => void;
}

/** Ask the user. False when they close the window or another question takes its place. */
export function ask(q: Omit<Question, 'answer' | 'other'>): Promise<boolean> {
  return new Promise((resolve) => {
    useStore.getState().question?.answer(false);
    const answer = (yes: boolean) => {
      if (useStore.getState().question === mine) useStore.setState({ question: null });
      resolve(yes);
    };
    const mine: Question = { ...q, answer };
    useStore.setState({ question: mine });
  });
}

/** Ask with three answers: true for the action, 'other' for the second choice, false for cancel. */
export function choose(
  q: Omit<Question, 'answer' | 'other'> & { other: { label: string; danger?: boolean } },
): Promise<true | 'other' | false> {
  return new Promise((resolve) => {
    useStore.getState().question?.answer(false);
    let settled = false;
    const done = (value: true | 'other' | false) => {
      if (settled) return;
      settled = true;
      if (useStore.getState().question === mine) useStore.setState({ question: null });
      resolve(value);
    };
    const mine: Question = { ...q, other: { ...q.other, run: () => done('other') }, answer: (yes) => done(yes) };
    useStore.setState({ question: mine });
  });
}
