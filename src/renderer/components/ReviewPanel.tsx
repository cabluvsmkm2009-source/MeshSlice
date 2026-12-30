import { useEffect } from 'react';
import { useStore } from '../store';
import { Icon } from '../icons';
import { CompareSection } from './left-panel/CompareSection';
import { OutcomesSection } from './left-panel/OutcomesSection';
import { PreflightSection } from './left-panel/PreflightSection';
import { ModalTabs } from './Modal';

export type ReviewTab = 'checks' | 'compare' | 'fix';

const TABS: { id: ReviewTab; label: string }[] = [
  { id: 'checks', label: 'Checks' },
  { id: 'compare', label: 'Compare' },
  { id: 'fix', label: 'Fix this print' },
];

/** Beside the view: checks before slicing, a comparison of two slices, and fixes for a print that went wrong. */
export function ReviewPanel({ tab, setTab, onClose }: { tab: ReviewTab; setTab: (t: ReviewTab) => void; onClose: () => void }) {
  const objects = useStore((s) => s.objects);
  const settings = useStore((s) => s.settings);
  // The checks run only while they are on screen, so paints and edits do not wait for them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the models or settings starts a new check.
  useEffect(() => {
    if (tab !== 'checks') return;
    const t = setTimeout(() => void useStore.getState().runPreflight(), 450);
    return () => clearTimeout(t);
  }, [objects, settings, tab]);
  return (
    <aside className="preview-panel review-panel">
      <div className="section-head">
        <h3>{TABS.find((t) => t.id === tab)?.label}</h3>
        <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close this panel">
          <Icon name="close" />
        </button>
      </div>
      <ModalTabs label="Checks and fixes" tabs={TABS} value={tab} onChange={setTab} />
      <PreflightSection active={tab === 'checks'} />
      <CompareSection active={tab === 'compare'} />
      <OutcomesSection active={tab === 'fix'} />
    </aside>
  );
}
