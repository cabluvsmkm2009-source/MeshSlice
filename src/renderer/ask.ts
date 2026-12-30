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
  answer: (yes: boolean) => void;
}

/** Ask the user. False when they close the window or another question takes its place. */
export function ask(q: Omit<Question, 'answer'>): Promise<boolean> {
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
