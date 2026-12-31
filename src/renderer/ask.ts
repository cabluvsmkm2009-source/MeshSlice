// One question at a time inside the app, in place of the system's own pop-ups.
import type { Question } from './state/app';

export type { Question };

/** What the questions need from the store. */
interface QuestionStore {
  getState(): { question: Question | null };
  setState(patch: { question: Question | null }): void;
}
let store: QuestionStore;

/** The store gives itself here. It uses actions that ask, so this file cannot import it. */
export function setQuestionStore(s: QuestionStore): void {
  store = s;
}

/** Ask the user. False when they close the window or another question takes its place. */
export function ask(q: Omit<Question, 'answer' | 'other'>): Promise<boolean> {
  return new Promise((resolve) => {
    store.getState().question?.answer(false);
    const answer = (yes: boolean) => {
      if (store.getState().question === mine) store.setState({ question: null });
      resolve(yes);
    };
    const mine: Question = { ...q, answer };
    store.setState({ question: mine });
  });
}

/** Ask with three answers: true for the action, 'other' for the second choice, false for cancel. */
export function choose(
  q: Omit<Question, 'answer' | 'other'> & { other: { label: string; danger?: boolean } },
): Promise<true | 'other' | false> {
  return new Promise((resolve) => {
    store.getState().question?.answer(false);
    let settled = false;
    const done = (value: true | 'other' | false) => {
      if (settled) return;
      settled = true;
      if (store.getState().question === mine) store.setState({ question: null });
      resolve(value);
    };
    const mine: Question = { ...q, other: { ...q.other, run: () => done('other') }, answer: (yes) => done(yes) };
    store.setState({ question: mine });
  });
}
