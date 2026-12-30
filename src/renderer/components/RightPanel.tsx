import { useEffect, useState, type ReactNode } from 'react';
import { withMod } from '../shortcut-list';
import { useStore } from '../store';
import { SettingsQuery } from './right-panel/controls';
import { PrinterGroup } from './right-panel/PrinterGroup';
import { EngineGroup } from './right-panel/EngineGroup';
import { InfillGroup, QualityGroup, TempGroup, WallsGroup } from './right-panel/PrintGroups';
import { AdhesionGroup, SupportGroup } from './right-panel/SupportGroups';
import { RetractionGroup, SpeedGroup } from './right-panel/MotionGroups';
import { GcodeGroup, PostGroup } from './right-panel/GcodeGroups';
import { ResinGroup } from './right-panel/ResinGroup';

type SettingsGroupId =
  | 'printer'
  | 'resin'
  | 'engine'
  | 'temp'
  | 'quality'
  | 'walls'
  | 'infill'
  | 'support'
  | 'adhesion'
  | 'speed'
  | 'retraction'
  | 'gcode'
  | 'post';

const SETTINGS_GROUPS: { id: SettingsGroupId; tile: string; title: string }[] = [
  { id: 'printer', tile: 'Printer', title: 'Printer' },
  { id: 'resin', tile: 'Resin', title: 'Resin slicing' },
  { id: 'engine', tile: 'Engine', title: 'Slicing engine' },
  { id: 'temp', tile: 'Temp', title: 'Temp settings' },
  { id: 'quality', tile: 'Quality', title: 'Quality' },
  { id: 'walls', tile: 'Walls', title: 'Walls and solid layers' },
  { id: 'infill', tile: 'Infill', title: 'Infill' },
  { id: 'support', tile: 'Support', title: 'Support' },
  { id: 'adhesion', tile: 'Adhesion', title: 'Adhesion' },
  { id: 'speed', tile: 'Speed', title: 'Speed' },
  { id: 'retraction', tile: 'Retraction', title: 'Retraction and cooling' },
  { id: 'gcode', tile: 'G-code', title: 'Start / end G-code' },
  { id: 'post', tile: 'Post', title: 'Post-processing' },
];

function GroupIcon({ id }: { id: SettingsGroupId }) {
  const paths: Record<SettingsGroupId, ReactNode> = {
    printer: (
      <>
        <path d="M6 3h12" />
        <path d="M6 3v18" />
        <path d="M18 3v18" />
        <rect x="9" y="8" width="6" height="4" rx="1" />
        <path d="M4 21h16" />
      </>
    ),
    resin: (
      <>
        <path d="M8 3h8l2 5v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8l2-5z" />
        <path d="M6 9h12M10 13h4M10 16h4" />
      </>
    ),
    engine: (
      <>
        <rect x="7" y="7" width="10" height="10" rx="2" />
        <path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" />
      </>
    ),
    temp: (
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
    walls: (
      <>
        <rect x="4" y="5" width="16" height="14" rx="2" />
        <path d="M4 12h16M12 5v7M8 12v7M16 12v7" />
      </>
    ),
    infill: (
      <>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M4 12h16M12 4v16" />
      </>
    ),
    support: (
      <>
        <path d="M5 20h14" />
        <path d="M8 20V9l4-4 4 4v11" />
        <path d="M8 13h8" />
      </>
    ),
    adhesion: (
      <>
        <ellipse cx="12" cy="15" rx="7" ry="3" />
        <ellipse cx="12" cy="15" rx="3" ry="1.2" />
      </>
    ),
    speed: <path d="M13 3L7 13h4l-1 8 7-11h-4l0-7z" />,
    retraction: (
      <>
        <path d="M5 5h14" />
        <path d="M12 20V8" />
        <path d="M8 12l4-4 4 4" />
      </>
    ),
    gcode: (
      <>
        <path d="M9 7l-5 5 5 5" />
        <path d="M15 7l5 5-5 5" />
      </>
    ),
    post: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 8v4l3 2" />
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

export function RightPanel({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const loadSlicerDownloads = useStore((st) => st.loadSlicerDownloads);
  const [openGroup, setOpenGroup] = useState<SettingsGroupId | null>(null);
  const [query, setQuery] = useState('');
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
        {!searching && (
          <div className="tool-grid right-group-grid" role="group" aria-label="Settings groups">
            {SETTINGS_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                className={`tool-tile ${openGroup === g.id ? 'active' : ''}`}
                aria-pressed={openGroup === g.id}
                title={`${g.title}: open or close these settings`}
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
        {searching && <p className="muted small settings-none">No setting has this name. Try another word.</p>}
        {openGroup === null && !searching && (
          <p className="muted small right-group-hint">Click a tile to open its settings. Click the same tile again to close them.</p>
        )}
        <SettingsQuery.Provider value={query}>
          <PrinterGroup active={openGroup === 'printer'} />
          <ResinGroup active={openGroup === 'resin'} />
          <EngineGroup active={openGroup === 'engine'} />
          <TempGroup active={openGroup === 'temp'} />
          <QualityGroup active={openGroup === 'quality'} />
          <WallsGroup active={openGroup === 'walls'} />
          <InfillGroup active={openGroup === 'infill'} />
          <SupportGroup active={openGroup === 'support'} />
          <AdhesionGroup active={openGroup === 'adhesion'} />
          <SpeedGroup active={openGroup === 'speed'} />
          <RetractionGroup active={openGroup === 'retraction'} />
          <GcodeGroup active={openGroup === 'gcode'} />
          <PostGroup active={openGroup === 'post'} />
        </SettingsQuery.Provider>
      </div>
    </aside>
  );
}
