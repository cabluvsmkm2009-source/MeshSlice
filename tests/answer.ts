import type { Question } from '../src/renderer/ask';
import { useStore } from '../src/renderer/store';

/** Answers every question the app asks, in place of the user. Returns the way to stop. */
export function answerQuestions(reply: (q: Question) => boolean): () => void {
  return useStore.subscribe((s, before) => {
    const q = s.question;
    if (q && q !== before.question) queueMicrotask(() => q.answer(reply(q)));
  });
}
