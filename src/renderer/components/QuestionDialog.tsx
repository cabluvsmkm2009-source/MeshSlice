import { useStore } from '../store';
import { Modal } from './Modal';

export function QuestionDialog() {
  const q = useStore((s) => s.question);
  if (!q) return null;
  return (
    <Modal key={q.title + q.text} title={q.title} label={q.title} className="question-card" onClose={() => q.answer(false)}>
      <p>{q.text}</p>
      <div className="question-actions">
        {!q.info && (
          <button className="btn" onClick={() => q.answer(false)}>
            Go back
          </button>
        )}
        <button className={`btn ${q.danger ? 'danger' : 'primary'}`} onClick={() => q.answer(true)}>
          {q.action}
        </button>
      </div>
    </Modal>
  );
}
