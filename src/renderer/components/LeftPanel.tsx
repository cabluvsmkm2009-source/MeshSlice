import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { ErrorBoundary } from './ErrorBoundary';
import { MenuGroupIcon } from './left-panel/controls';
import { MENU_GROUPS, type MenuGroupId, type MenuItemId } from './left-panel/constants';
import { FeatureSection } from './left-panel/FeatureSection';
import { OpenScadSection } from './left-panel/OpenScadSection';
import { CalibrationSection, PartsSection, ShapeSection, SvgSection, TextSection } from './left-panel/AddSections';
import { ObjectsSection, PlatesSection, SelectionSection } from './left-panel/SceneSections';
import { ToolsSection } from './left-panel/ToolsSection';
import { EditModelSection } from './left-panel/EditModelSection';
import { PreflightSection } from './left-panel/PreflightSection';
import { CompareSection } from './left-panel/CompareSection';
import { OutcomesSection } from './left-panel/OutcomesSection';
import { HeightRangesSection, ObjectSettingsSection } from './left-panel/SubSections';
import { CadSection } from './left-panel/CadSection';
import { AssemblySection, ConfigsSection, DrawingSection, GenerativeSection, SimulationSection } from './left-panel/ExtraSections';

export function LeftPanel({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const selectedId = useStore((s) => s.selectedId);
  const selectedIds = useStore((s) => s.selectedIds);
  const selected = useStore((s) => s.objects.find((o) => o.id === s.selectedId));
  const objects = useStore((s) => s.objects);
  const settings = useStore((s) => s.settings);
  const runPreflight = useStore((s) => s.runPreflight);

  // Group tiles (Scene, Add, Edit) open and close like the settings tiles; one group and one item show at a time.
  const [openGroup, setOpenGroup] = useState<MenuGroupId | null>('scene');
  const [openItem, setOpenItem] = useState<MenuItemId | null>('plates');
  // Pre-slice analysis runs while the Checks panel is open, after a model or print-setting change.
  // It stays off while the panel is closed, so paints and edits do not wait for mesh analysis.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the models or settings starts a new check.
  useEffect(() => {
    if (openItem !== 'preflight') return;
    const t = setTimeout(() => void useStore.getState().runPreflight(), 450);
    return () => clearTimeout(t);
  }, [objects, settings, runPreflight, openItem]);

  const chooseGroup = (g: MenuGroupId) => {
    if (openGroup === g) {
      setOpenGroup(null);
      setOpenItem(null);
    } else {
      setOpenGroup(g);
      setOpenItem(MENU_GROUPS.find((x) => x.id === g)?.items[0].id ?? null);
    }
  };

  const hasSelection = selectedIds.length === 1 && !!selectedId && !selected?.blocker;
  // Sub-buttons of the open group. Object settings, height ranges and features show only when a model is selected.
  const groupItems = MENU_GROUPS.find((g) => g.id === openGroup)?.items ?? [];
  const subItems: { id: MenuItemId; label: string; title: string }[] = [
    ...groupItems,
    ...(openGroup === 'edit' && selected && hasSelection
      ? [
          ...((selected.features?.length ?? 0) > 0
            ? [{ id: 'features' as const, label: 'Features', title: 'Steps of the selected model' }]
            : []),
          { id: 'object-settings' as const, label: 'Object settings', title: 'Walls, solid layers and infill for this object' },
          { id: 'height-ranges' as const, label: 'Height ranges', title: 'Height range modifiers for this object' },
        ]
      : []),
  ];

  return (
    <aside className={`panel left menu-panel ${collapsed ? 'collapsed' : ''}`}>
      <button
        className="menu-collapse"
        onClick={onToggle}
        title={collapsed ? 'Open the menu' : 'Collapse the menu'}
        aria-label={collapsed ? 'Open the menu' : 'Collapse the menu'}
        aria-expanded={!collapsed}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={collapsed ? 'M10 6l6 6-6 6' : 'M14 6l-6 6 6 6'} />
        </svg>
      </button>
      <div className="menu-head">
        <h2>Menu</h2>
      </div>
      <div className="menu-body">
        <div className="tool-grid menu-group-grid" role="group" aria-label="Menu groups">
          {MENU_GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`tool-tile ${openGroup === g.id ? 'active' : ''}`}
              aria-pressed={openGroup === g.id}
              title={`${g.title}: open or close these items`}
              onClick={() => chooseGroup(g.id)}
            >
              <span className="tool-tile-icon">
                <MenuGroupIcon id={g.id} />
              </span>
              <span className="tool-tile-label">{g.label}</span>
            </button>
          ))}
        </div>
        {openGroup && (
          <div className="menu-sub-row" role="group" aria-label={`${openGroup} items`}>
            {subItems.map((it) => (
              <button
                key={it.id}
                type="button"
                className={`menu-sub-btn ${openItem === it.id ? 'active' : ''}`}
                aria-pressed={openItem === it.id}
                title={it.title}
                onClick={() => setOpenItem(it.id)}
              >
                {it.label}
              </button>
            ))}
          </div>
        )}
        {openGroup === null && (
          <p className="muted small right-group-hint">Click a tile to open its items. Click the same tile again to close them.</p>
        )}
        <ErrorBoundary name="This panel" resetKey={openItem}>
          <PlatesSection active={openItem === 'plates'} />
          <ObjectsSection active={openItem === 'objects'} />
          <ShapeSection active={openItem === 'shape'} />
          <PartsSection active={openItem === 'parts'} />
          <CalibrationSection active={openItem === 'calibration'} />
          {openItem === 'openscad' && <OpenScadSection />}
          <TextSection active={openItem === 'text'} />
          <SvgSection active={openItem === 'svg'} />
          <SelectionSection active={openItem === 'selection'} />
          <ToolsSection active={openItem === 'tools'} />
          <EditModelSection active={openItem === 'edit-model'} />
          <PreflightSection active={openItem === 'preflight'} />
          <CompareSection active={openItem === 'compare'} />
          <OutcomesSection active={openItem === 'fix-print'} />
          {openItem === 'features' && <FeatureSection />}
          <ObjectSettingsSection active={openItem === 'object-settings'} />
          <HeightRangesSection active={openItem === 'height-ranges'} />
          {openItem === 'cad' && <CadSection />}
          {openItem === 'assembly' && <AssemblySection />}
          {openItem === 'configs' && <ConfigsSection />}
          {openItem === 'drawing' && <DrawingSection />}
          {openItem === 'simulation' && <SimulationSection />}
          {openItem === 'generative' && <GenerativeSection />}
        </ErrorBoundary>
      </div>
    </aside>
  );
}
