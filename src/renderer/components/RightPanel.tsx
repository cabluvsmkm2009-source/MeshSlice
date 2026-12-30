import { useEffect, useState, type ReactNode } from 'react';
import { withMod } from '../shortcut-list';
import { useStore } from '../store';
import { SettingsQuery } from './right-panel/controls';
import { PrinterGroup } from './right-panel/PrinterGroup';
import { EngineGroup } from './right-panel/EngineGroup';
import { CommonGroup } from './right-panel/CommonGroup';
import { QualityGroup, SpeedGroup, StrengthGroup, SupportGroup, TemperatureGroup } from './right-panel/PrintGroups';
import { AdvancedGroup } from './right-panel/AdvancedGroup';
import { ResinGroup } from './right-panel/ResinGroup';
import { useOrcaSettings } from './right-panel/OrcaExtras';

type SettingsGroupId = 'quality' | 'strength' | 'support' | 'speed' | 'temperature' | 'advanced';

const SETTINGS_GROUPS: { id: SettingsGroupId; tile: string; title: string }[] = [
  { id: 'quality', tile: 'Quality', title: 'Layers, seam, ironing and fuzzy skin' },
  { id: 'strength', tile: 'Strength', title: 'Walls, solid layers and infill' },
  { id: 'support', tile: 'Support', title: 'Support, skirt, brim and raft' },
  { id: 'speed', tile: 'Speed', title: 'Speed, retraction and travel' },
  { id: 'temperature', tile: 'Heat', title: 'Temperature, flow and cooling' },
  { id: 'advanced', tile: 'Advanced', title: 'Colors, print sequence, G-code and pauses' },
];

function GroupIcon({ id }: { id: SettingsGroupId }) {
  const paths: Record<SettingsGroupId, ReactNode> = {
    temperature: (
      <>
        <path d="M12 4a2 2 0 0 0-2 2v8a4 4 0 1 0 4 0V6a2 2 0 0 0-2-2z" />
        <path d="M12 10v6" />
      </>
    ),
    quality: (
      <>
        <path d="M12 4l8 4-8 4-8-4 8-4z" />
        <path d="M4 12l8 4 8-4" />
        <path d="M4 16l8 4 8-4" />
      </>
    ),
    strength: (
      <>
        <rect x="4" y="5" width="16" height="14" rx="2" />
        <path d="M4 12h16M12 5v7M8 12v7M16 12v7" />
      </>
    ),
    support: (
      <>
        <path d="M5 20h14" />
        <path d="M8 20V9l4-4 4 4v11" />
        <path d="M8 13h8" />
      </>
    ),
    speed: <path d="M13 3L7 13h4l-1 8 7-11h-4l0-7z" />,
    advanced: (
      <>
        <path d="M9 7l-5 5 5 5" />
        <path d="M15 7l5 5-5 5" />
      </>
    ),
  };
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[id]}
    </svg>
  );
}

/** Reads OrcaSlicer's own list inside the search context. */
function OrcaSettingsLoader() {
  useOrcaSettings();
  return null;
}

export function RightPanel({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const loadSlicerDownloads = useStore((st) => st.loadSlicerDownloads);
  const [openGroup, setOpenGroup] = useState<SettingsGroupId | null>(null);
  const [query, setQuery] = useState('');
  const [printerOpen, setPrinterOpen] = useState(false);
  const resin = useStore((st) => st.settings.printerType === 'resin');
  const showAll = useStore((st) => st.showAllSettings);
  const setShowAll = useStore((st) => st.setShowAllSettings);
  const searching = query.trim() !== '';

  useEffect(() => {
    void loadSlicerDownloads();
  }, [loadSlicerDownloads]);

  return (
    <aside className={`panel right settings-panel ${collapsed ? 'collapsed' : ''}`}>
      <button
        className="menu-collapse"
        onClick={onToggle}
        title={collapsed ? 'Open the slicer settings' : 'Collapse the slicer settings'}
        aria-label={collapsed ? 'Open the slicer settings' : 'Collapse the slicer settings'}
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
          <path d={collapsed ? 'M14 6l-6 6 6 6' : 'M10 6l6 6-6 6'} />
        </svg>
      </button>
      <div className="menu-head">
        <h2>Slicer settings</h2>
      </div>
      <div className={`menu-body ${searching ? 'settings-found' : ''}`}>
        <input
          type="search"
          className="printer-search settings-search"
          placeholder="Search settings…"
          aria-label="Search the slicer settings"
          title={`Find a setting by its name (${withMod('F')})`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
          }}
        />
        {searching && <p className="muted small settings-none">No setting has this name. Try another word.</p>}
        <SettingsQuery.Provider value={query}>
          <OrcaSettingsLoader />
          <CommonGroup detailsOpen={printerOpen} onDetails={() => setPrinterOpen(!printerOpen)} />
          <PrinterGroup active={printerOpen} />
          <EngineGroup active={printerOpen && !resin} />
          {resin ? (
            <ResinGroup active />
          ) : (
            <>
              {!searching && !resin && (
                <div className="tool-grid right-group-grid" role="group" aria-label="Settings groups">
                  {SETTINGS_GROUPS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      className={`tool-tile ${openGroup === g.id ? 'active' : ''}`}
                      aria-pressed={openGroup === g.id}
                      title={g.title}
                      onClick={() => setOpenGroup(openGroup === g.id ? null : g.id)}
                    >
                      <span className="tool-tile-icon">
                        <GroupIcon id={g.id} />
                      </span>
                      <span className="tool-tile-label">{g.tile}</span>
                    </button>
                  ))}
                </div>
              )}
              <QualityGroup active={openGroup === 'quality'} />
              <StrengthGroup active={openGroup === 'strength'} />
              <SupportGroup active={openGroup === 'support'} />
              <SpeedGroup active={openGroup === 'speed'} />
              <TemperatureGroup active={openGroup === 'temperature'} />
              <AdvancedGroup active={openGroup === 'advanced'} />
              {!searching && (
                <label className="field check all-settings">
                  <span className="field-label">Show all OrcaSlicer settings</span>
                  <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
                </label>
              )}
            </>
          )}
        </SettingsQuery.Provider>
      </div>
    </aside>
  );
}
