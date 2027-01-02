# MeshSlice Studio — UI/UX Audit

Audit date: 2027-01-01 · Revised 2027-01-01: H-01 re-rated from High to Medium and renamed M-14 (§4.3); score unchanged · Version audited: 0.8.6 · Commit: `5816007` (main) · Platform: macOS (darwin), 1440×900 test viewport and the app's default 1480×940 window.

This report is audit and recommendations only. No source code, dependency or config was changed. The only files added are `docs/ui-ux-audit.md` and 48 screenshots in `docs/audit-screenshots/`.

---

## 1. Executive summary

- **Overall score: 70 / 100** (weighted rubric in §5), confidence **Medium**. Realistic score after the quick wins and medium items in §6: **78–80**; after the large items: **83–84** (estimates reconciled in §5.4).
- **What MeshSlice is:** a slicer-first hybrid. It has the 3-pane workbench and Prepare/Preview flow of OrcaSlicer/Cura, attached to a CAD, repair and sculpt toolset closer to Meshmixer/Blender, with 4 printer protocols and a print-farm window. It is neither a pure beginner tool like Tinkercad nor a pure power tool like Blender; its closest public comparison is OrcaSlicer with a built-in mesh editor.
- **What is already good:** all measured text/background pairs in both themes pass WCAG AA 4.5:1 (lowest 4.80:1), modals use a real focus trap with Escape and focus return, slice results switch to Preview and open at the top layer with print time and filament, errors are plain-language, preview simulation is live, and Emergency stop is reachable from every modal header while a printer is busy.
- **Top 5 problems:** three High findings — (H-02) the left Model panel duplicates and competes tool names; (H-03) the printer chip and printer form show conflicting state; (H-04) preview toolpaths are color-only and nearly invisible in the light theme — plus (M-01) fixed side panels that silently collapse below 1400 px and (M-14, was H-01, re-rated from High) export has no control in the window, though File ▸ Export already has G-code and all model formats. The overcrowded Print window (M-02) is next.
- **Top 5 fixes:** add a visible Export menu/action (QW-1); add printer form titles and a neutral chip state (QW-2); give the Preview legend patterns + a dark preview stage (QW-5); restructure the left panel into flat, uniquely named sections (MD-1); make side panels resizable and drawers on narrow windows (MD-2). All are detailed in §6.

---

## 2. Method and what was and wasn't tested

### 2.1 Discovery (code)

Stack: Electron `45.8.3` main process + React `19.3.1` + TypeScript, bundled with Vite/esbuild; custom store on `zustand` `5.1.1`; 3D viewport on `three` `0.188.0`; plain CSS with custom properties (5 files, 3,501 lines). Slicing engines: OrcaSlicer, PrusaSlicer, built-in. Tests: `bun test`, `bun run ui-check`, `bun run smoke`.

Key UI files read (screen-by-screen files are listed in §3.1):

| Area | Files |
|---|---|
| Window shell / entry | `electron/main.ts`, `electron/preload.ts`, `electron/app-menu.ts`, `src/renderer/main.tsx`, `src/renderer/App.tsx`, `index.html` (repo root) |
| Top bar, status, modals | `components/TopBar.tsx`, `components/StatusBar.tsx`, `components/Modal.tsx`, `components/SettingsDialog.tsx`, `components/PreferencesDialog.tsx`, `components/ShortcutsDialog.tsx` |
| Left / right panels | `components/LeftPanel.tsx`, `components/left-panel/*.tsx`, `left-panel/constants.ts`, `components/RightPanel.tsx`, `right-panel/CommonGroup.tsx`, `right-panel/PrintGroups.tsx`, `right-panel/controls.tsx` |
| Preview | `components/PreviewPanel.tsx`, `components/preview/PreviewLegend.tsx`, `components/preview/SimulationControls.tsx`, `core/types.ts` |
| Viewport | `viewport/Viewport.tsx`, `viewport/Viewport3D.ts`, `viewport/camera.ts`, `viewport/pointer.ts`, `components/TransformOverlay.tsx`, `components/ToolBar.tsx` |
| Print / Farm / CAD | `components/PrintDialog.tsx`, `components/print/*.tsx`, `components/Farm*`, `components/print/PrinterForm.tsx`, `components/SketchEditor.tsx`, `components/left-panel/SceneSections.tsx` |
| Styles / theme | `styles/base.css`, `layout.css`, `stage.css`, `dialogs.css`, `misc.css`, `theme.ts` |
| Shortcuts / help | `shortcut-list.ts`, `shortcuts.ts`, `settings-search.ts`, `setting-help.ts`, `docs/user-guide.md` |

### 2.2 Runtime walkthrough and screenshots

The app was run against temporary profiles (`--use-mock-keychain`, mock printers), so the installed MeshSlice Studio and the user's real data in `~/Library/Application Support/MeshSlice` were not touched.

1. `bun run ui-check -- --shots docs/audit-screenshots` — **ALL PASS, exit 0**. Covered slicer setup, settings/search/themes, Print window (form, webcam live/broken/recovered, job queue, status, locked controls, min window), Farm window (default, queue, library, controls, phone/alert/care tabs, Spools, Spoolman, min window), history, and Bambu form. Screenshots: `00-*` … `24-*`.
2. `SMOKE_SHOTS=docs/audit-screenshots bun run smoke` — **exit 0**. Covered the CAD workspace: `cad-outline.png`, `cad-sketch.png`, `cad-part.png`, `cad-changed.png`, `cad-round-face.png`, `cad-thread.png`, `cad-join.png`, `cad-joined.png`.
3. A temporary CDP script (in `/tmp`, not in the repo) drove the main window at 1440×900 to capture the states `ui-check` does not: empty plate (`30-empty-plate.png`), selected model + transform overlay (`31-model-selected.png`), sliced preview at layer 150 and layer 9 (`32-preview.png`, `32b-preview-layer.png`), off-bed error (`33-error-off-bed.png`), Preferences (`34-preferences.png`), Shortcuts (`35-shortcuts.png`), Edit ▸ Tools (`36-edit-tools.png`).

Screenshots viewed directly: `00`, `00b`, `00c`, `00d` (dark/light), `01`, `02`, `04`, `09`, `10`, `11`, `15`, `20`, `21`, `23`, `30`, `31`, `32`, `32b`, `33`, `34`, `35`, `36`, plus `cad-sketch` and `cad-part`. The other captures passed in `ui-check` but were not inspected visually: `00a`, `03`, `05`, `05-picture-problem`, `06`, `07`, `08`, `12`, `12b`, `13`, `14`, `14b`, `16`, `20b`, `20c`, `22`, `24`, and the other six `cad-*` shots. Claims about those screens rest on code and the passing run.

### 2.3 Measurements

- **Text contrast** was computed from the tokens in `base.css:6–72` for the pairs listed in §7.2. Lowest text pair: `--muted` on light `--stage` = 4.80:1; all text pairs pass AA. Input boundary `--border-2` against `--field` is only 1.52:1 (dark) / 1.65:1 (light) — see L-03.
- **Preview palette contrast** was computed from `FEATURE_COLORS` (`src/core/types.ts:124–137`) against `--stage` dark `#101319` and light `#dfe5ee` (results in H-04).
- Counts: 20 distinct hard-coded hex literals outside the token blocks — 15 in `layout.css`, `misc.css`, `dialogs.css`, `stage.css` and 5 in `base.css` after line 72 — plus an inline boot colour `#cbd5e1` in `index.html:14`; 12 inline `<svg>` blocks in components (14 with the two icon modules); 3,012 CSS lines in the four component stylesheets (3,501 including `base.css`).

### 2.4 What was NOT tested

- **Windows and Linux** rendering, window chrome, native menu behavior and font fallback. Findings that depend on OS fonts are marked code-inferred.
- **Screen readers** (VoiceOver/NVDA) and a full keyboard-only pass; a real screen-reader session was not run.
- **HiDPI, 125–150 % OS scaling, and displays below 1100×700** (app `minWidth: 1100`, `minHeight: 700`, `electron/main.ts:243–246`). Narrow-window behaviour was observed only at 1100×700 (`09-farm-min-window.png`, `15-print-min-window.png`).
- **Light theme in Preview mode** and **light theme in the Print/Farm windows** were not captured; the light-theme palette finding is measured from constants, not from a rendered screenshot (stated in H-04).
- **Real printer hardware, real OrcaSlicer/PrusaSlicer engine runs, large STL/3MF import performance, and every advanced tool** (Sculpt brushes, Plane cut, Fit to bed, Measure, simulation playback). `ui-check` and `smoke` exercised the built-in engine with mock printers.
- **Native OS menus** were read in `electron/app-menu.ts`, not screenshotted.
- **Performance** was judged from code and observed responsiveness of the scripted runs, not from instrumented timings.
- Findings tagged **code-inferred** below have no screenshot.

---

## 3. Screen inventory and user-journey maps

### 3.1 Screen inventory

| Screen / state | Screenshots (`docs/audit-screenshots/`) | Primary code |
|---|---|---|
| First run — slicing setup modal | `00-slicer-setup.png` | `components/SlicerSetup.tsx` |
| Settings panel (default, search, dark, light) | `00a-settings.png`, `00c-settings-search.png`, `00d-theme-dark.png`, `00d-theme-light.png` | `RightPanel.tsx`, `right-panel/*`, `base.css` |
| Notice in status bar | `00b-notice.png` | `StatusBar.tsx`, `App.tsx` |
| Model workspace — empty | `30-empty-plate.png` | `EmptyHint.tsx`, `LeftPanel.tsx` |
| Model workspace — model selected | `31-model-selected.png` | `TransformOverlay.tsx`, `Viewport.tsx` |
| Model workspace — Edit ▸ Tools | `36-edit-tools.png` | `left-panel/ToolsSection.tsx`, `constants.ts` |
| Model workspace — off-bed error | `33-error-off-bed.png` | `StatusBar.tsx`, `store-slice.ts` |
| Preferences / Shortcuts | `34-preferences.png`, `35-shortcuts.png` | `PreferencesDialog.tsx`, `ShortcutsDialog.tsx` |
| Preview — top layer (150/150) and layer 9 | `32-preview.png`, `32b-preview-layer.png` | `PreviewPanel.tsx`, `PreviewLegend.tsx` |
| CAD — outline, sketch, part, change, round face, thread, join, joined | `cad-outline.png`, `cad-sketch.png`, `cad-part.png`, `cad-changed.png`, `cad-round-face.png`, `cad-thread.png`, `cad-join.png`, `cad-joined.png` | `SketchEditor.tsx`, `left-panel` CAD sections |
| Print window — form / Bambu form / end of form | `01-print-form.png`, `21-bambu-form.png`, `22-bambu-form-end.png` | `PrintDialog.tsx`, `print/PrinterForm.tsx` |
| Print window — webcam live / broken / recovered | `02-print-webcam-live.png`, `12-print-webcam-broken-stream.png`, `12b-print-webcam-recovered.png` | `print/WebcamSection.tsx` |
| Print window — printing, locked controls, job queue | `10-print-status-printing.png`, `11-print-controls-locked.png`, `03-print-job-queue.png` | `print/StatusSection.tsx`, `print/JobSection.tsx` |
| Print window — history, retry, completed, Spoolman | `13-print-history-retry.png`, `14-print-history-completed.png`, `14b-print-history-spoolman.png` | `print/HistorySection.tsx` |
| Print window — min window (1100×700) | `15-print-min-window.png` | `misc.css` |
| Farm window — default, queue, library, controls, min window | `04-farm-default.png`, `05-farm-queue.png`, `05-picture-problem.png`, `06-farm-library.png`, `07-farm-printing-queue.png`, `08-farm-controls.png`, `09-farm-min-window.png`, `16-farm-library-queued.png` | `Farm*.tsx`, `misc.css` |
| Farm — phone view, alerts, care, spool library, Spoolman | `20-farm-phone.png`, `20b-farm-phone-alerts.png`, `20c-farm-care.png`, `23-spools.png`, `24-spoolman-use.png` | `Farm*.tsx` |

Screens with no screenshot: About/update dialogs, native File/Edit/View menus, preflight (`Checks`) results with a real issue, Compare, Fix this print, slice-in-progress overlay, error boundary panels, print-farm modals for editing queues/spools. These were assessed from code only.

### 3.2 Journey A — First launch → import STL → position → slice → preview → export G-code

1. **Launch.** Window opens 1480×940. On first run the **Set up slicing** modal blocks the window (`00-slicer-setup.png`): *1. Get OrcaSlicer* shows **Download OrcaSlicer (360 MB)** and *I installed it myself: look again*; *2. Choose your printer* shows the Orca profile picker. The primary button *Use OrcaSlicer without a printer profile* is **disabled until OrcaSlicer is installed**, so the only enabled path is the secondary *Use the built-in slicer* (or the 360 MB download). Trade-offs are not explained (M-12).
2. **Empty workspace.** Left: Add ▸ Shape tiles. Centre: empty plate with "Start with a model" card — *Import model*, *Add box*, *Add cylinder* (`30-empty-plate.png`). Right: Slicer settings (Common: layer height 0.2 mm, infill 20 %, supports off, adhesion Skirt). 3 choices.
3. **Import.** Top bar *Import* (⌘I), the card's *Import model*, or drag-and-drop a file on the window. Native file dialog. In the `ui-check` run a dropped `bracket.stl` was imported with a notice in the status bar.
4. **Select and place.** Select the model (click, ⌘A); the viewport shows the transform overlay with Move/Rotate/Scale/Copy, X/Y/Z position and size fields in mm, a size-on-plate chip and a home (reset view) icon (`31-model-selected.png`). Type coordinates, drag the gizmo, or press M/R/S. **Decision point:** laying a face flat is in *Edit ▸ Tools ▸ Lay flat* — the left panel must be switched from Add ▸ Shape to Edit first (H-02).
5. **Settings.** Adjust layer height, infill, supports, adhesion inline; optional search (⌘F or the search box); six group tiles open full groups; *Show all OrcaSlicer settings* toggles hundreds of raw settings. Engine/profile changes are behind *Printer and engine…* (M-06, M-07).
6. **Slice.** Top bar *Slice* (⌘Enter). Busy overlay with spinner and *Cancel* (Escape also cancels). On success `showSlice()` sets `mode: 'preview'` and jumps to the top layer (`store-slice.ts:34–46`); if the plate changed during slicing, the app discards the result and says "The plate or its settings changed while it was sliced. Slice again." (`store-slice.ts:101–107`).
7. **Preview.** Auto-switch to Preview (`32-preview.png`): print time, filament, `Layer 150 / 150`, slider, First/Prev/Next/Last, Go to layer, Simulate print, Show-in-preview legend, Segments, engine name. This is the strongest part of the workflow.
8. **Export.** **Works, but only from the native menu.** There is no Export control in the window (M-14, was H-01; re-rated from High in §4.3). **File ▸ Export** already contains **G-code**, **G-code of all plates…**, **STL**, **3MF**, **OBJ**, **STEP** and **Selected as files…** (`electron/app-menu.ts:38–49`); on macOS this menu is in the system menu bar, not in the window. **Plates ▸ Export all…** in the left panel covers multi-plate projects only (`left-panel/SceneSections.tsx:17–34`). Then the native Save dialog.

Happy path cost: about **9–12 actions** (setup choice, import + dialog, select, optional positioning, slice, export menu + save dialog). The path works; its weak points are export discoverability, tool naming, light-theme Preview legibility and the lack of a visible view preset.

### 3.3 Journey B — Scale, rotate, duplicate, lay flat

1. Select a model; overlay appears (Move/Rotate/Scale tabs, axis fields, Copy, lock proportions in Scale, reset view).
2. **Move:** press M or click Move; type X/Y/Z in mm; or drag the axis gizmo. The chip shows rounded size on plate.
3. **Rotate:** press R; type degrees around X/Y/Z; or drag rotation rings.
4. **Scale:** press S; type size per axis; toggle the lock for proportional scaling.
5. **Duplicate:** *Copy* button or ⌘D; copies are placed in a row beside the model ("More copies fill the row, then start the next row").
6. **Lay a face flat:** switch to Edit ▸ Tools ▸ Lay flat (also selectable face via Face & edge). Undo/Redo (⌘Z / ⇧⌘Z) cover each step; both are disabled while the sketch editor is open, which has its own undo.
7. Friction: no view presets to check the result from the top/front (M-03); Edit tools are two levels deep and the panel does not follow the selection (H-02); the overlay covers the top-left of the plate and has no collapse control.

### 3.4 Journey C — Repair or edit a mesh

1. Select the model → **Edit ▸ Shape**: Repair, Split parts, Smooth, Simplify, Mirror, Hollow, Round, Chamfer, Combine, Plane cut, Fit to bed, Auto split. Repair is one click; shape-rebuilding tools warn that paint can be removed (user guide).
2. **Edit ▸ Tools:** Face & edge (pulls/replaces faces, holes, rounds/bevels with a persistent *Features* history), Sketch & extrude (simple outline on bed), Sculpt (12 brushes, mask, symmetry, detail layers; voxel size limit), Measure, Paint.
3. **CAD ▸ Sketch:** full parametric sketcher (`cad-sketch.png`, `cad-part.png`): lines, rectangles, circles, arcs, curves, dimensions, rules (Level, Parallel, Equal, Tangent), status "Closed and fully defined"; Finish → extrude/revolve/sweep/loft; later steps (hole, round, thread, repeat, join/cut) build a history that follows earlier size edits (`cad-thread.png`, `cad-joined.png`).
4. **Checks** (top bar): thin walls, overhangs, sharp edges, separate shells, mesh faults + fixes; Compare; Fix this print. Checks are skipped above 30,000 triangles.
5. Friction: two "Sketch" entry points and two "Shape" entry points (H-02); sculpt/paint/face picking are pointer-only (M-11); the depth is impressive but the entry vocabulary is not.

### 3.5 Journey D — Change printer, filament or quality profile

1. **Slicer profile (right panel ▸ Common ▸ *Printer and engine…*).** Printer preset picker (about 1,200 Orca printers; searchable *Find printer*), material preset picker, engine selection, custom start/end G-code, bed mesh, *Show all OrcaSlicer settings* (`00a-settings.png`, `00c-settings-search.png`, user guide). Import profile… accepts PrusaSlicer `.ini`, Orca `.json`, MeshSlice files.
2. **Quality.** Layer height, infill, supports and adhesion are inline fields in Common. Engine settings open through group tiles. There is no named quality preset to recall or save (M-07).
3. **Network printer (Print window).** *Add printer* or *Edit* opens a form with protocol (OctoPrint, Moonraker, PrusaLink, Bambu Lab), then server URL/API key or access code/serial, then *Test connection*. Chips select the active printer. In the captured states the chip label and form state disagree (H-03, `21-bambu-form.png`).
4. **Farm window.** Queue, library, controls, phone view, care, spools, Spoolman (`04-*`, `05-*`, `06-*`, `08-*`, `20*`, `23-*`, `24-*`). It is a second, separate command centre and is discoverable mainly through the footer line at the bottom of the Print window (L-04).
5. Friction: "Printer" means both a slicer profile and a network device (M-06); Print window form overload (M-02); no quality presets (M-07).

### 3.6 Journey E — Recover from an error

| Error | What the user sees | Recovery path | Evidence |
|---|---|---|---|
| Bad or unsupported import | Status-bar notice in plain language | Retry with another file | `ui-check` run; `StatusBar.tsx:12–20` |
| Model off the bed | "Box is outside the bed (220 × 220 × 250 mm). Move it inside the bed or pick a larger printer." — no button, model not framed | Switch to Move, find object row, type coordinates | `33-error-off-bed.png` (M-04; text in `core/plate.ts:41`) |
| Slice failure | Persistent error notice from `sliceErrorText(err, objects, settings)`; busy overlay cleared | Fix settings/model, slice again | `store-slice.ts:112–118` (code) |
| Plate changed during slice | "The plate or its settings changed while it was sliced. Slice again." — result discarded | Slice again | `store-slice.ts:103–107` (code) |
| Cancel slice | Cancel button or Escape; "Slicing canceled." info notice; finished plates stay in Slice all plates | Slice again | user guide; `slice-cancel.ts` |
| Broken webcam | Message in the webcam pane with a Refresh button | Refresh → live image returns | `12-print-webcam-broken-stream.png` → `12b-print-webcam-recovered.png` |
| Printer busy / failure | Status pane with progress; controls locked when not allowed; Emergency stop in every modal header | Retry from history, E-stop | `10-print-status-printing.png`, `11-print-controls-locked.png`, `13-print-history-retry.png` |
| Panel crash | `.part-failed` card with the panel's error | Rest of window keeps working | `misc.css:164–183` (code-inferred) |

Friction: off-bed recovery has no action (M-04); info notices vanish after 6 s (M-08); error boundary and slice-failure screens were not exercised live.

---

## 4. Findings

Severity scale: **Critical** = blocks a core task or loses data; **High** = makes a core task hard to find, ambiguous or error-prone; **Medium** = adds friction or confusion on common paths; **Low** = polish or maintainability. **No Critical finding was observed.**

Nielsen heuristics are cross-checked as `#1`–`#10` (Visibility of status, Match with real world, User control, Consistency, Error prevention, Recognition, Efficiency, Minimalist design, Error recovery, Help).

### 4.1 Findings table (sorted by severity)

| ID | Category | Sev | Location (screen + file:line) | What is wrong and why it matters | Screenshot / evidence | Nielsen |
|---|---|---|---|---|---|---|
| **H-02** | Layout/IA | High | Left Model panel; `LeftPanel.tsx:28–60, 96–130`; `left-panel/constants.ts:116–159` | **Duplicated, competing tool names in a 2-level menu.** Add ▸ *Shape* (primitives: Box, Cylinder, Sphere, Cone + Parts, Calibration, OpenSCAD, Text, SVG logo) vs Edit ▸ *Shape* (10 mesh actions); Edit ▸ Tools (7 tools) contains *Sketch & extrude* while CAD ▸ *Sketch* is the parametric sketcher; *Arrange* is a one-item group; Edit hides up to 17 tools across two pills, and 3 conditional pills (Features, Object settings, Height ranges) appear when a model is selected. The panel opens on Add ▸ Shape even when a model is selected. Users must guess which "Shape"/"Sketch" they need. | `30-empty-plate.png`, `36-edit-tools.png`, `31-model-selected.png` | #4, #6, #8 |
| **H-03** | Feedback/State · Print | High | Print window ▸ Printer; `PrintDialog.tsx:28–57`; `print/PrinterForm.tsx:27–46, 126–142` | **The active chip and the open form show two different states as one.** With "Add printer" open, the old printer chip ("Octo One · OctoPrint") stays highlighted in blue, the form has no title distinguishing new from edit (button still says *Add printer*, name placeholder "My printer", type defaults to OctoPrint), and the chip is the only way to edit a non-active printer — which first makes it the active print target. Wrong-target edits and sends are likely. | `01-print-form.png`, `21-bambu-form.png` (Octo One chip active, form set to Bambu Lab), `22-bambu-form-end.png` | #1, #5, #4 |
| **H-04** | Visual · Accessibility · Viewport | High | Preview legend and 3D toolpaths; `core/types.ts:124–137`; `preview/PreviewLegend.tsx:38–47`; `stage.css:454–540` | **Colour-only, low-discrimination toolpath encoding.** Five warm pastels (Wall-Outer `#ffd166`, Wall-Inner `#ff9f1c`, Gap-Fill `#f59e0b`, Solid `#ff7b54`, Infill `#e0457b`) are hard to separate on the dark stage; Travel is dim (`#4f6690`, 3.22:1). On the light stage **10 of 12 line colours are below 3:1** (Wall-Outer 1.14, Skirt 1.71, Gap-Fill 1.70, Solid 2.02; only Infill 3.12 and Travel 4.56 pass). The layer-150 view reads as a noisy tangle, and swatches are 10 px colour dots only, so there is no second cue for colourblind users (WCAG 1.4.1, 1.4.11). | `32-preview.png`, `32b-preview-layer.png`; contrast computed from `FEATURE_COLORS` vs `--stage` (`#101319` / `#dfe5ee`); light-theme Preview not screenshotted (code-measured) | #1, #6; WCAG 1.4.1/1.4.11 |
| **M-01** | Layout · Viewport | Medium | Window layout; `App.tsx:29–31, 154–184`; `layout.css:17–20, 50–58, 181–190`; `electron/main.ts:243–246` | **Fixed 300/304 px panels silently collapse.** Below 1400 px the Model panel closes itself in Preview/Checks; below 1200 px the settings panel closes; the only reopen control is a 24 px edge tab (`.menu-collapse`). `minWidth` is 1100, so at minimum size both panels are always collapsed. On a 1366×768 laptop the user enters collapsed Preview with no message. | `15-print-min-window.png`, `09-farm-min-window.png` | #3, #8 |
| **M-02** | Layout · Workflow | Medium | Print window; `PrintDialog.tsx:29–65`; `print/PrinterForm.tsx:118–220`; `dialogs.css:81–86`; `misc.css:100–108` | **One long scroll mixes configuration and monitoring.** Printer chips → full add/edit form (protocol-dependent fields) → Job → Status → Webcam → footer link. In a 700 px-tall window the printer form or status is below the fold; the Bambu form fills the modal by itself. Frequent tasks (watch status, job queue) are buried under configuration. | `01-print-form.png`, `21-bambu-form.png`, `22-bambu-form-end.png`, `10-print-status-printing.png`, `15-print-min-window.png` | #8, #7 |
| **M-03** | Viewport | Medium | Viewport overlay; `TransformOverlay.tsx:213–221`; `viewport/camera.ts:22–28`; `StatusBar.tsx:27–35` | **No view presets and few orientation cues.** No Top/Front/Isometric buttons, no view cube/axis compass; the only camera reset is an unlabeled home icon beside the size chip. Orbit/pan/zoom (left-drag orbit, right/middle-drag pan, wheel zoom) matches slicer convention, but is documented only in the status bar and Shortcuts dialog. | `30-empty-plate.png`, `31-model-selected.png`, `35-shortcuts.png` | #6, #4 |
| **M-04** | Feedback | Medium | Status bar error; `core/plate.ts:41`; `StatusBar.tsx:12–20`; `App.tsx:145–152` | **Off-bed error has no recovery action.** The message is clear ("Box is outside the bed… Move it inside the bed or pick a larger printer") but there is no *Move to bed* / *Fit view* button and the offending model is not framed — in the captured state it is off-screen. Recovery means finding the object row and typing coordinates. | `33-error-off-bed.png` | #9 |
| **M-05** | Consistency | Medium | Top bar, Print, Preview; `TopBar.tsx:48–66, 111–135`; `PrintDialog.tsx:32–35`; `PreviewLegend.tsx:20–24` | **Command naming and punctuation drift.** Commands that open dialogs/windows disagree on ellipsis: *Import*, *Save* and *Add printer* have none, while *Farm…*, *Print…*, *Printer and engine…* and *Export all…* use one; *Slice*, *Quick preview* and *Checks* are actions/views that should stay without one. The same concept is "Show in preview" (legend) vs "Preview" (tab); "Model" tab vs "MODEL" panel header; "built-in slicer" (guide) vs "built-in engine" (UI). | `30-empty-plate.png`, `31-model-selected.png`, `32-preview.png` | #4 |
| **M-06** | Consistency (concepts) | Medium | Right panel vs Print window; `right-panel/CommonGroup.tsx:21–55`; `RightPanel.tsx:126–173`; `PrintDialog.tsx:30–41` | **"Printer" means two things.** Right panel ▸ Presets ▸ *Printer* is a slicer machine profile (bed size, G-code flavour). Print window ▸ *Printer* is a network device. Nothing cross-references them ("this profile is not linked to a printer"), so "Send" can target a different machine than the profile describes. | `00a-settings.png`, `31-model-selected.png`, `01-print-form.png` | #2, #4 |
| **M-07** | Workflow | Medium | Right panel ▸ Common; `right-panel/CommonGroup.tsx:56–104`; `RightPanel.tsx:126–173` | **No named quality presets.** Printer and material have preset pickers; quality is only raw Layer height / Infill / Supports / Adhesion (Orca's own profile picker is inside engine settings). There is no saved "0.20 Standard" / "0.28 Draft" to switch in one click, so numbers are retyped per project. | `00a-settings.png`, `00c-settings-search.png`, `31-model-selected.png` | #7, #6 |
| **M-08** | Feedback | Medium | Status bar notices; `App.tsx:145–152`; `StatusBar.tsx:12–20` | **Notices replace the hint row, and info notices auto-clear after 6 s.** Errors stay (good), but slice notes, recovery-save results and connection messages can vanish before being read; there is no message history in the UI (Help ▸ Show Problem Log is a log viewer). | `00b-notice.png`, `33-error-off-bed.png` | #1 |
| **M-09** | Feedback/State | Medium | Window title / top bar; `electron/main.ts:248`; `TopBar.tsx:41–43`; `App.tsx:105–118` | **No project name or unsaved-changes marker.** Window title is always "MeshSlice Studio"; the top bar shows the brand only. Users cannot tell which project is open or whether edits are saved before export or close (the prompt appears only on close). | `30-empty-plate.png`, `31-model-selected.png` (title bar) | #1 |
| **M-10** | Visual · Typography | Medium | `base.css:133–137`; `index.html:8` | **"Inter" is declared but not shipped.** No `@font-face`, no font asset; text renders in SF Pro / Segoe UI / Roboto / DejaVu per OS. Wrapping and weight vary across platforms, and the fixed 300 px panels are tuned to one font. The CSP at `index.html:8` already allows `font-src 'self' data:`, so bundling Inter needs no CSP change. | `00d-theme-dark.png`, `00d-theme-light.png`; code | #4 |
| **M-11** | Accessibility | Medium | Viewport and sketch canvas; `viewport/pointer.ts`; `SketchEditor.tsx`; `Viewport.tsx`; `misc.css:233–257`; `layout.css:50–58`; `stage.css:51–89` | **Keyboard stops at the canvas; some targets are small.** Face/edge picking, sketch geometry, sculpt and paint have no keyboard alternative. Info icon is 18 px with a 26 px click area via `::after inset: -4px` (`misc.css:233–257`), the edge tab is 24 px wide, and `.tf-btn` toolbar buttons are compact. | `36-edit-tools.png`, `cad-sketch.png`, `35-shortcuts.png`; code | #5, #7; WCAG 2.1.1, 2.5.8 |
| **M-12** | Learnability | Medium | First-run modal; `components/SlicerSetup.tsx:22–52`; `right-panel/controls.tsx:211` | **First-run modal makes a 360 MB download the main path.** The primary button (*Use OrcaSlicer without a printer profile*) is disabled until OrcaSlicer is installed (`SlicerSetup.tsx:30–41`); the only enabled paths are *Download OrcaSlicer (360 MB)* (a separate download button, `right-panel/controls.tsx:211`) or the secondary *Use the built-in slicer*. No trade-off is explained (full print features vs quick looks and simple prints), and there is no help link, so a first-time user either starts a large download or picks the built-in engine without knowing the difference. | `00-slicer-setup.png`, `docs/user-guide.md` ▸ Slice | #10, #5 |
| **M-13** | Code health | Medium | Stylesheets; `misc.css:34–42`; `dialogs.css:111, 601–670, 730–791, 948`; `stage.css:307, 402–408`; `base.css:304–311, 356, 461`; `index.html:14`; 3,012 CSS lines in these four files (3,501 with `base.css`) | **Hard-coded hex values bypass the token system:** 15 distinct literals across `layout.css`, `misc.css`, `dialogs.css`, `stage.css`, 5 more in `base.css` after the token blocks (20 total), plus the inline boot colour `#cbd5e1` in `index.html:14`. Examples: e-stop `#c62828` / `#e05252` / `#a81f1f` (`misc.css:34–42`), sketch selected `#fb923c` (`dialogs.css:601, 616–617, 641, 670`), preflight/sim `#16a34a`, `#dc2626`, `#f59e0b`, `#a855f7`, `#22d3ee`, `#ef4444`, `#fb923c` (`dialogs.css:730–791`), webcam background `#0b0e14` (`dialogs.css:111`), orca-hit hover `#fff` (`dialogs.css:948`), start dot `#4ade80` (`stage.css:307`), orca-hit hover `#5b97ff` (`stage.css:406–407`), white `#fff`/`#ffffff` (`stage.css:402, 408`, `misc.css:36`, `base.css:356`), status dots `#49a6ff`, `#47c98a`, `#f0ad4e` (`base.css:304, 308, 311`), boot error `#fecaca` (`base.css:461`). Sketch orange and e-stop red are identical in both themes; preview colours live only in JS. Theme parity needs manual grep. | CSS lines cited | #4 |
| **M-14** | Layout/IA · Workflow | Medium | Main window top bar; `TopBar.tsx:44–67, 111–135`; `electron/app-menu.ts:38–49`; `left-panel/constants.ts:116–159` | **Export is complete in File ▸ Export, but absent from the window.** The native **File ▸ Export** menu already has **G-code**, **G-code of all plates…**, **STL**, **3MF**, **OBJ**, **STEP** and **Selected as files…** (`electron/app-menu.ts:38–49`; `docs/user-guide.md:198`). Import, Save, Slice and Print are also in the top bar, so Preview ends with no next-step control; export depends on the native menu (system menu bar on macOS, in-window menu bar on Windows/Linux). *Save* saves the project, not a model or G-code. Re-rated from High — see §4.3. | `30-empty-plate.png`, `31-model-selected.png`, `32-preview.png`; `layout.css:22` still documents an "Export group" that no longer exists | #2, #4, #6, #7 |
| **L-01** | Visual | Low | Modals; `dialogs.css:14–25`; `PrintDialog.tsx:29` | Print modal is a 720 px card in a 1480 px window: dense narrow column, large empty side margins, internal scroll even when the desktop has room (Farm modal is 980 px). | `21-bambu-form.png`, `03-print-job-queue.png`, `04-farm-default.png` | #8 |
| **L-02** | Code health | Low | `icons.tsx` (52 lines), `tool-icons.tsx` (263 lines), component SVGs | Two custom icon modules plus 12 inline `<svg>` blocks in components (14 with the two icon modules); no single size/stroke contract, so weight and alignment can drift as icons are added. | `grep -c "<svg"`: 12 in components, 1 each in `icons.tsx` and `tool-icons.tsx` | #4 |
| **L-03** | Accessibility | Low | Inputs; `base.css:15, 49` (`--border-2`); `base.css` (no `::placeholder` rule); `print/PrinterForm.tsx` | **Input legibility.** The only field boundary is `--border-2`, which against `--field` measures 1.52:1 (dark) / 1.65:1 (light) — below the 3:1 guideline for UI component boundaries (WCAG 1.4.11), and the field fill barely differs from the panel. Placeholder text uses the UA default with no token; that is **code-inferred** and likely below 4.5:1 on dark fields. | Measured from `base.css` tokens; placeholder code-inferred | #6; WCAG 1.4.11, 1.4.3 |
| **L-04** | Copy · Feedback | Low | Print window footer; `PrintDialog.tsx:58–64`; `RightPanel.tsx:169–171` | Helper copy sits at the very bottom of long scrolls ("Temperatures, moves… are in Farm"), so the Farm window is easy to miss. *Show all OrcaSlicer settings* adds hundreds of raw engine-named settings with no warning. | `21-bambu-form.png`, `00a-settings.png` | #10, #6 |

### 4.2 Issue-count summary

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | — |
| High | 3 | H-02 … H-04 |
| Medium | 14 | M-01 … M-14 |
| Low | 4 | L-01 … L-04 |

M-14 is the former H-01. It was re-rated from High to Medium in this revision; see §4.3.

### 4.3 Re-rating note: H-01 → M-14 (High → Medium)

This revision re-checks H-01 from the first edition and moves it to Medium. To keep the ID true to its severity, it is renamed **M-14** and listed at the end of the Medium block.

- **What the app already has.** The native **File ▸ Export** submenu is complete and already includes G-code and every model format (§3.2 step 8; M-14). The user guide documents it (`docs/user-guide.md:54, 198`). On macOS the menu is in the system menu bar; on Windows and Linux it is the in-window menu bar. Export was not run live in this audit; this re-check rests on the menu template, the action handlers and the guide.
- **Why not High.** §4 defines High as "makes a core task hard to find, ambiguous or error-prone". Export is not missing or ambiguous: it is in the standard desktop File menu, it covers every format, and it does not cause errors. The gap adds friction and recall on the last step of Journey A, which fits Medium ("adds friction or confusion on common paths"). For consistency, Blender also keeps export under File ▸ Export (with command search as an extra path), and §5 scores it 9 for Workflow efficiency and 7 for Layout & IA. Comparator practice is analyst knowledge, not tested in this audit (§5.1).
- **Why it is still a finding.** The app window's top bar carries Import, Save, Slice and Print but no Export, and Preview ends without a next-step action. OrcaSlicer, Bambu Studio, PrusaSlicer and Cura all expose export or save in the window or at the end of Preview (analyst knowledge, not tested in this audit). `layout.css:22` still describes an "Export group", which suggests an in-window control existed before. QW-1 remains a quick win.
- **Effect on counts and score.** High findings go from 4 to 3 (H-02, H-03, H-04); Medium findings go from 13 to 14. The overall score stays **70.0**: category scores in §5 rest on the UI state, and the in-window export gap is still there. Severity labels set priority, not score. The Top 5 order is H-02, H-03, H-04, M-01, M-14; M-02 is next.

---

## 5. Competitive scorecard

### 5.1 Positioning

MeshSlice is judged as a **desktop hybrid for FDM printing**: slicer workflow + mesh/CAD editing + print management. Comparators are judged against their own purpose (Tinkercad is not a slicer; Blender is not a print manager). Comparator scores are analyst estimates from documented public characteristics of current versions, **not hand-timed tests in this audit**; treat them as ±2–3 points. Meshmixer is discontinued (development ended in 2021; last release v3.5, 2018) and is scored as legacy.

- **Tinkercad** — browser-based beginner CAD by Autodesk: primitives + holes, workplanes, guided projects, excellent onboarding, no slicing or printer control. Scored against that narrower scope.
- **Blender** — open-source 3D suite: best-in-class viewport, gizmos and shortcuts; very steep learning curve; not a slicer.
- **PrusaSlicer** — mature plater/settings/results workflow, presets, variable layer height, support painting; dense, legacy-styled UI.
- **OrcaSlicer** — modern Prepare/Preview/Device fork of Bambu Studio (itself a PrusaSlicer fork): presets, calibration, line-type legend, strong preview; very dense; limited mesh repair.
- **Bambu Studio** — polished Prepare/Preview/Device experience with presets and calibration; account/cloud-centric.
- **Cura** — simple staged workflow (Prepare/Preview/Monitor), settings search with basic/advanced modes, clean layout; fewer editing tools.
- **Meshmixer** — strong mesh sculpt/repair/bridge tools; dated dark UI; development ended in 2021 (last release v3.5, 2018).

### 5.2 Score table (0–10 per category)

| Category (weight) | MeshSlice | Meshmixer | Tinkercad | Blender | PrusaSlicer | OrcaSlicer | Bambu Studio | Cura |
|---|---|---|---|---|---|---|---|---|
| Visual design & polish (15 %) | **7** | 4 | 8 | 7 | 6 | 8 | 8 | 7 |
| Layout & information architecture (15 %) | **6** | 7 | 8 | 7 | 8 | 8 | 8 | 7 |
| 3D viewport & manipulation (15 %) | **7** | 8 | 7 | 10 | 8 | 8 | 8 | 7 |
| Workflow efficiency (15 %) | **7** | 7 | 8 | 9 | 9 | 9 | 9 | 8 |
| Feedback & error handling (10 %) | **8** | 5 | 8 | 7 | 8 | 8 | 8 | 8 |
| Learnability & onboarding (10 %) | **7** | 5 | 10 | 3 | 7 | 6 | 6 | 8 |
| Consistency (10 %) | **7** | 5 | 8 | 7 | 8 | 8 | 8 | 8 |
| Accessibility (5 %) | **7** | 3 | 6 | 4 | 5 | 5 | 5 | 5 |
| Performance feel / responsiveness (5 %) | **8** | 6 | 7 | 8 | 8 | 8 | 8 | 7 |
| **Weighted total (/100)** | **70.0** | **58.5** | **79.0** | **72.5** | **76.0** | **78.0** | **78.0** | **73.5** |

### 5.3 Basis for each MeshSlice category score

| Category | Score | One-line justification | Main findings |
|---|---|---|---|
| Visual design & polish | 7 | Coherent, modern token-based dark/light themes with AA text contrast and consistent control styling; held back by color-only preview palette (near-invisible on light stage), unbundled Inter, hard-coded theme colours and 12 px micro-labels everywhere. | H-04, M-10, M-13 |
| Layout & IA | 6 | Clean 3-pane workbench with good progressive disclosure in settings, but export has no control in the window (File ▸ Export is complete), the left menu duplicates tool names, side panels are fixed-width and silently collapse on common laptop widths, and the Print window is one long scroll. | H-02, M-01, M-02, M-14 |
| 3D viewport & manipulation | 7 | Conventional mouse mapping, numeric transform fields, damping, shadows, clean bed and grid, live preview simulation; missing view presets/orientation aid, no camera hints on canvas, pointer-only advanced tools. | H-04, M-03, M-11 |
| Workflow efficiency | 7 | Strong: drag-and-drop, 25+ shortcuts, shortcut dialog, auto-switch to Preview at top layer, stale-slice guard, quiet defaults, settings search, multi-plate. Missing: export in the window (File ▸ Export works), named quality presets, printer/quality flow split across three surfaces. | M-02, M-07, M-12, M-14 |
| Feedback & error handling | 8 | Plain-language errors, persistent errors, busy overlay with cancel, stale-slice message, locked controls, webcam retry, always-available Emergency stop, live slice stats. Weakened by ambiguous printer state, off-bed error without recovery, 6 s info-notice timeout, no dirty/project indicator. | H-03, M-04, M-08, M-09 |
| Learnability & onboarding | 7 | Empty-state card, tooltips with shortcut hints, Shortcuts dialog, status-bar hints, settings help text and search, user guide; no interactive onboarding, first-run modal makes an OrcaSlicer download the main path while the built-in option is secondary, jargon-heavy advanced settings, duplicated labels. | H-02, M-05, M-12 |
| Consistency | 7 | One Modal component (focus trap/Escape/return), one Button system, consistent icon buttons, shared settings widgets; naming/punctuation drift, "Printer" overloaded, missing form state distinction. | H-03, M-05, M-06 |
| Accessibility | 7 | Good: focus-visible ring, modal focus trap, labelled icon buttons and dialogs, `aria-pressed` toggles, reduced-motion support, AA text contrast in both themes, keyboard camera controls. Gaps: colour-only preview with 10/12 line colours below 3:1 in light theme, keyboard stops at canvas tools, several sub-24 px targets, unknown placeholder contrast. | H-04, M-11, L-03 |
| Performance feel | 8 | Lightweight React + Three.js stack, WebGL failure guard (`Viewport.tsx:72`), slicing in a worker (`slice-plate.ts:116, 140`) with Cancel/Escape (`store-slice.ts:95–98`) and busy overlay, responsive scripted runs; not instrumented and no large-model test. | — |

### 5.4 Overall, confidence, and realistic upside

- **MeshSlice overall: 70.0 / 100. Confidence: Medium.** Scores rest on measured contrast, screenshots and code reading; no formal usability test and no Windows/Linux session were done. The §4.3 re-rating changes priority labels, not scores: the in-window export gap still counts in Layout & IA and Workflow efficiency.
- **Ranking (not like-for-like):** Tinkercad 79.0 (scope-limited), OrcaSlicer 78.0, Bambu Studio 78.0, PrusaSlicer 76.0, Cura 73.5, Blender 72.5, **MeshSlice 70.0**, Meshmixer 58.5. MeshSlice is the only product in the set that spans slicing, mesh repair, parametric CAD, printer control and a farm window; its score is dragged down by IA and viewport basics rather than by missing capability.
- **What score could it reach?** About **75 after the quick wins** (QW-1…QW-9), **78–80 after quick wins + medium items** (MD-1…MD-8), and **83–84 after the large redesigns** (LG-1…LG-4). The per-item gains in §6 are not strictly additive; the post-fix figures come from the category-score estimates below, rounded to 0.1 and kept conservative.

| Stage | Visual | Layout | Viewport | Workflow | Feedback | Learnability | Consistency | Accessibility | Performance | Weighted |
|---|---|---|---|---|---|---|---|---|---|---|
| Current | 7.0 | 6.0 | 7.0 | 7.0 | 8.0 | 7.0 | 7.0 | 7.0 | 8.0 | **70.0** |
| After quick wins (QW-1…QW-9) | 7.5 | 6.5 | 7.5 | 7.5 | 8.6 | 7.4 | 7.5 | 7.5 | 8.0 | **74.8** |
| After quick + medium (MD-1…MD-8) | 8.0 | 7.4 | 7.8 | 8.0 | 8.8 | 7.9 | 8.3 | 8.0 | 8.0 | **79.8** |
| After large items (LG-1…LG-4) | 8.4 | 8.1 | 8.2 | 8.2 | 8.9 | 8.5 | 8.7 | 8.5 | 8.0 | **83.7** |

With these fixes MeshSlice would sit alongside OrcaSlicer/Bambu Studio for capability (capability was never its weakness); the remaining gaps would be learnability and cross-platform evidence, which LG-5 (usability testing) and a Windows pass would address.

---

## 6. Prioritized roadmap

Effort: **S** < 1 day, **M** 1–5 days, **L** > 5 days. Gains are rubric points on the 0–10 category scale.

### 6.1 Quick wins (S)

| ID | Fixes | Change | Files | Effort | Expected gain |
|---|---|---|---|---|---|
| **QW-1** | M-14 (was H-01) | **Visible Export.** Add an *Export* split-button/menu to the top bar (and a primary *Export G-code* in Preview) reusing the existing File ▸ Export actions: G-code, G-code of all plates, STL, 3MF, OBJ, STEP, Selected as files. Keep File menu entries. | `components/TopBar.tsx`, `electron/app-menu.ts` / preload IPC, new small `ExportMenu`, `styles/layout.css` | S | Layout +0.5, Workflow +0.5, Learnability +0.2 |
| **QW-2** | H-03 | **Printer form state.** Title the form "New printer" or "Edit <name>"; while a form is open, suppress the active highlight on chips (show "editing…" on the chip being edited, with a Save tone); add an edit (pencil) affordance per chip so editing does not require changing the active printer. Disable Send while a form is open. | `components/PrintDialog.tsx`, `print/PrinterForm.tsx`, `styles/misc.css` | S | Feedback +0.5, Consistency +0.3 |
| **QW-3** | M-04 | **Off-bed recovery.** Extend notices with optional actions; for off-bed errors add *Move to bed* (reuse the existing move/fit-to-bed logic) and *Fit view*, and frame the selected object's bounding box. | `App.tsx`, `StatusBar.tsx`, `store-types.ts`, `store-slice.ts`, transform store | S | Feedback +0.4, Workflow +0.2 |
| **QW-4** | M-03 | **View presets.** Add Top / Front / Iso / Home buttons beside the existing home icon (bottom-right or overlay corner) and keys `1` / `2` / `3` / `0` (or numpad-equivalent); smooth transition, disabled under `prefers-reduced-motion`. | `components/TransformOverlay.tsx`, `viewport/camera.ts`, `shortcuts.ts`, `shortcut-list.ts`, `styles/stage.css` | S | Viewport +0.5 |
| **QW-5** | H-04 | **Preview legibility.** Keep the Preview stage dark in both themes (option A, recommended) and add a pattern/hatch to legend swatches and rendered line types (option B: per-theme palette). Hide Travel by default or draw it dashed; enlarge legend swatches to 14 px with pattern fill. | `components/preview/PreviewLegend.tsx`, `core/types.ts`, `styles/stage.css`, preview renderer | S | Visual +0.5, Accessibility +0.5, Viewport +0.2 |
| **QW-6** | M-09 | **Project identity.** Show project name and an unsaved dot in the top bar; set the window title to "<project> — MeshSlice Studio" and add "•" when dirty, via IPC. | `TopBar.tsx`, `store-*`, `electron/main.ts` | S | Feedback +0.3 |
| **QW-7** | M-05 (part) | **Label and ellipsis pass.** Add "…" to commands that open a dialog or window and wait for more input (Import…, Save…, Add printer…, Export…); keep no ellipsis on actions and views that act at once (Slice, Checks, Quick preview, Undo, Redo); align "Show in preview" → "Line types", and use one term for built-in engine/slicer; apply across tooltips and the guide. | `TopBar.tsx`, dialogs, guide | S | Consistency +0.3 |
| **QW-8** | M-10 | **Font decision.** Bundle Inter (variable woff2; the CSP at `index.html:8` already allows `font-src 'self' data:`), or remove the declaration and set a deliberate cross-platform stack; never leave a half-declared font. | `styles/base.css`, `index.html` (preload only), assets | S | Visual +0.2 |
| **QW-9** | M-12 | **First-run copy and states.** Add one line per path (Orca: full print features, 360 MB download; built-in: quick looks and simple prints, no download), explain the disabled Orca button next to it ("install OrcaSlicer first"), and add a "?" link to the guide. Keep the default as chosen in Open Question 3. | `components/SlicerSetup.tsx` | S | Learnability +0.3 |

**Subtotal after quick wins:** 70.0 → **74.8** (§5.4 table). Every item is small, local, and testable with existing `ui-check` screenshots.

### 6.2 Medium changes (M)

| ID | Fixes | Change | Files | Effort | Expected gain |
|---|---|---|---|---|---|
| **MD-1** | H-02, M-14 (remainder) | **Flatten the left panel.** Keep Plate at top, then four flat sections with unique names and no pills-inside-pills: **Add** (Box, Cylinder, Sphere, Cone; Parts, Calibration, OpenSCAD, Text, SVG logo), **Edit** (Tools: Select, Lay flat, Measure, Sketch & extrude → renamed *2D outline*, Paint, Face & edge, Sculpt; Shape: Repair, Hollow, Round edges, Combine, Separate pieces, Smooth, Simplify, Pattern, Cut to fit bed, Plane cut; conditional Object settings and Height ranges), **CAD** (rename *Sketch* to *Parametric sketch*; Joints, Versions, Drawing, Simulation, Generative), **Support** (Support). Move Arrange (a one-item group) into the transform overlay (center / align / mirror). Make the panel follow the selection (select a model → Edit). | `LeftPanel.tsx`, `left-panel/constants.ts`, sections, `layout.css` | M | Layout +0.7, Learnability +0.3, Consistency +0.2 |
| **MD-2** | M-01 | **Resizable, remembered panels; drawers on narrow windows.** Drag handles on left/right panels, widths stored in preferences; replace the 1400/1200 auto-close with overlay drawers + labelled 32 px tabs at <1280 px; never hide them without an on-screen indicator. Keep minimum window 1100×700 usable. | `App.tsx`, `layout.css`, `layout` state, `PreferencesDialog.tsx` | M | Layout +0.6, Viewport +0.2 |
| **MD-3** | M-02, L-04 | **Print window restructure.** Split into tabs inside the modal: **Print** (printer chips + Send/Job), **Printer setup** (form, connection test) and **Status & camera**; or at ≥900 px two columns with sticky action footer. Keep Status + Webcam visible without scrolling in the Print tab; move the Farm hint next to the printer chips. | `PrintDialog.tsx`, `print/PrinterForm.tsx`, `JobSection.tsx`, `dialogs.css`, `misc.css` | M | Layout +0.4, Workflow +0.4, Learnability +0.2 |
| **MD-4** | M-13 | **Complete the token system.** Move the 20 hex literals outside the token blocks (plus the inline boot colour and the preview JS constants) into semantic tokens (`--estop`, `--sketch-selected`, `--preview-*`, `--status-*`, `--sim-ok`, `--sim-bad`, `--webcam-bg`, `--field-border`, `--placeholder`) with light/dark values; expose `FEATURE_COLORS` as CSS custom properties so legend and renderer share one source. | `base.css`, `layout.css`, `misc.css`, `dialogs.css`, `stage.css`, `core/types.ts`, `index.html:14` | M | Consistency +0.3, Visual +0.2 |
| **MD-5** | M-07 | **Named quality presets.** Add a *Quality* preset picker in Common (Draft 0.28 / Standard 0.20 / Fine 0.12 / Custom) that writes the existing layer/infill/support fields, saves user presets, and shows what changed from default (reuse the Reset pill pattern). Respect Orca's own profile picker when Orca is the engine. | `right-panel/CommonGroup.tsx`, `store-settings`, `core/presets` | M | Workflow +0.5, Learnability +0.2 |
| **MD-6** | M-08 | **Non-blocking notices.** Info/success notices as dismissible toasts (top-centre of the stage or above the status bar) with a 10 s default or until dismissed when they contain an action; keep the hint row intact; add a "Messages" popover with the last 10 notices. Errors keep the status-bar alert style with an optional action. | `App.tsx`, `StatusBar.tsx`, `styles/misc.css` | M | Feedback +0.4 |
| **MD-7** | M-11, L-03 | **Keyboard and target pass.** Raise interactive targets to ≥24 px (info button to 24 px from 18 px with a 26 px hit area, edge tab 28 px, toolbar 32 px); add the `--placeholder` (5.70 / 4.97) and `--field-border` (3.47 / 3.76) tokens from §7.2; add keyboard alternatives where possible (Enter to confirm tool, Alt+arrows nudge the selection, Esc cancels tool, Tab cycles overlay fields); document canvas limits in Shortcuts. | `misc.css`, `layout.css`, `stage.css`, `Viewport3D.ts`, `shortcuts.ts`, `controls.tsx` | M | Accessibility +0.6, Viewport +0.2 |
| **MD-8** | M-06 | **Disambiguate "Printer".** Rename right-panel presets to *Slicer profile* (printer profile / material profile) and Print window to *Printers*; show the active printer profile's bed size next to the device, and add "Set up as print target" from a profile. | `right-panel/CommonGroup.tsx`, `RightPanel.tsx`, `PrintDialog.tsx`, guide | M | Consistency +0.4, Learnability +0.2 |

**Subtotal after quick + medium:** **79.8** (report as 78–80 conservatively, §5.4 table).

### 6.3 Large redesigns (L)

| ID | Fixes | Change | Files | Effort | Expected gain |
|---|---|---|---|---|---|
| **LG-1** | M-10, M-13, L-01, L-02 | **Design system package.** Tokens (colour, type, spacing, radius, elevation, motion), one Icon component with size/stroke contract replacing inline SVGs, shared Button/Field/Chip/Tile/Table primitives, state matrix, and visual snapshot tests generated by `ui-check --shots`. | `styles/*`, `icons.tsx`, `tool-icons.tsx`, shared components, `scripts/ui-check.ts` | L | Visual +0.8, Consistency +0.5, Accessibility +0.2 |
| **LG-2** | M-14, M-02, M-05 (remainder) | **Workflow stepper.** A persistent mode strip *Prepare → Preview → Print → Export* with a single primary action per step (Slice → Export G-code / Send to printer), context actions in the stage corner, and a unified Print/Farm command centre. Fold the separate Farm window entry into this strip. | `TopBar.tsx`, `App.tsx`, `PrintDialog.tsx`, Farm, store | L | Workflow +0.6, Layout +0.4, Feedback +0.2 |
| **LG-3** | M-12, learnability debt | **Guided onboarding and contextual help.** First-project checklist seeded with `samples/` (import overhang.stl → move/scale → lay flat → slice → inspect layers → export), tooltips with "Learn more" opening a help drawer from `docs/user-guide.md`, an intro tour for the viewport and preview legend. | `components/Onboarding*`, `setting-help.ts`, `EmptyHint.tsx`, `user-guide.md` build step | L | Learnability +0.9 |
| **LG-4** | H-04, M-03, M-11 | **Keyboard-first viewport and accessibility.** Camera presets with animated view cube, full keyboard model for transforms and numeric entry, screen-reader announcements for slice completion/layer/legend, colourblind-safe preview palettes (deuteranopia/protanopia/tritanopia presets) with pattern redundancy, 125–150 % UI scaling. | `viewport/*`, `TransformOverlay.tsx`, `PreviewLegend.tsx`, preview renderer, `styles/*` | L | Accessibility +0.8, Viewport +0.4, Visual +0.3 |
| **LG-5** | Validation | **Usability testing.** 5–8 participants (3 beginners, 3 slicer users, 2 CAD users) on tasks A–E; measure time-on-task, error rate, export discovery; re-score. This is research, not code. | — | L | Confidence High; validates or corrects §5 |

**Subtotal after large items:** **83.7** (report as 83–84, §5.4 table).

### 6.4 Before / after wireframes (top 3)

ASCII uses `...` for the ellipsis character in menus and buttons.

**1. QW-1 — Export in the window (M-14, was H-01)**

```text
BEFORE - no export control in the window
+----------------------------------------------------------------------------------------+
| MeshSlice Studio [Import] [Save] [Undo] [Redo] [Model|Preview] [Farm...] [Print...]    |
| [Checks] [Quick preview] [Slice]                                                       |
+----------------------------------------------------------------------------------------+
| Left 300 px: Add > Shape: [Box] [Cylinder] [Sphere] [Cone] [Parts] [Calibration]       |
|   [OpenSCAD] [Text] [SVG logo]                                                         |
| Center: 3D stage (bed, grid, transform overlay top-left, home icon)                    |
| Right 304 px: Slicer settings: Layer height 0.2 mm, Infill 20 %, Supports [ ],         |
|   Adhesion [Skirt][Brim][None]                                                         |
| Groups: Quality, Strength, Support, Speed, Heat, Advanced                              |
+----------------------------------------------------------------------------------------+
| Status bar: Left-drag: orbit Right-drag: pan Scroll: zoom ... 0 objects on the plate   |
| Export: native File menu only > Export > G-code / STL / 3MF / OBJ / STEP / Selected as |
|   files                                                                                |
+----------------------------------------------------------------------------------------+
```

```text
AFTER - Export split-button in the top bar; Preview ends in one primary action
+----------------------------------------------------------------------------------------+
| MeshSlice Studio - bracket.mslice * [Import...] [Save...] [Undo] [Redo] [Export v]     |
| [Model|Preview] [Farm...] [Print...] [Checks]                                          |
| [Quick preview] [Slice]                                                                |
+----------------------------------------------------------------------------------------+
| Export menu (opens from [Export v])                                                    |
| [Export G-code] [G-code of all plates] [Selected as files...]                          |
| [STL] [3MF] [OBJ] [STEP]                                                               |
+----------------------------------------------------------------------------------------+
| Preview stats card: Print time 1 h 42 min Filament 34.2 g [Export G-code] (primary)    |
| Window title shows project name; * = unsaved changes; File > Export entries stay.      |
+----------------------------------------------------------------------------------------+
```

**2. MD-1 — Left panel information architecture (H-02)**

```text
BEFORE - 4 group tiles, nested sub-pills, two Shape and two Sketch entries
+----------------------------------------------------------------------------------+
| [Add] [Arrange] [Edit] [CAD] <- 4 group tiles                                    |
| Add > (Shape)(Parts)(Calibration)(OpenSCAD)(Text)(SVG logo)                      |
| Add > Shape: [Box] [Cylinder] [Sphere] [Cone]                                    |
+----------------------------------------------------------------------------------+
| Edit > (Shape)(Tools)(Support)                                                   |
| Shape (10 tools): Separate pieces, Smooth, Simplify, Repair, Hollow, Round       |
|   edges, Combine, Pattern, Cut to fit bed, Plane cut                             |
| Tools (7 tools): Select, Lay flat, Measure, Sketch & extrude, Paint, Face &      |
|   edge, Sculpt                                                                   |
| + conditional pills: Features / Object settings / Height ranges                  |
+----------------------------------------------------------------------------------+
| Arrange > only Arrange (one-item group)                                          |
| CAD > (Sketch)(Joints)(Versions)(Drawing)(Simulation)(Generative)                |
| Two Shape entries (Add > Shape, Edit > Shape)                                    |
| Two sketch entries (Edit > Tools > Sketch & extrude, CAD > Sketch)               |
+----------------------------------------------------------------------------------+
```

```text
AFTER - flat, uniquely named sections; the panel follows the selection
+----------------------------------------------------------------------------------+
| 1 Plate                                                                          |
| 2 Add                                                                            |
| [Box] [Cylinder] [Sphere] [Cone]                                                 |
| [Parts] [Calibration] [OpenSCAD] [Text] [SVG logo]                               |
+----------------------------------------------------------------------------------+
| 3 Edit (opens automatically when a model is selected)                            |
| Tools: [Select] [Lay flat] [Measure] [2D outline] [Paint] [Face & edge] [Sculpt] |
| (2D outline was Sketch & extrude)                                                |
| Shape: [Repair] [Hollow] [Round edges] [Combine] [Separate pieces] [Smooth]      |
|   [Simplify] [Pattern] [Cut to fit bed] [Plane cut]                              |
| [Object settings] [Height ranges] (shown only with a selection)                  |
+----------------------------------------------------------------------------------+
| 4 CAD                                                                            |
| [Parametric sketch] [Joints] [Versions] [Drawing] [Simulation] [Generative]      |
| 5 Support                                                                        |
| [Support]                                                                        |
+----------------------------------------------------------------------------------+
| Arrange moves to the transform overlay (center / align / mirror); M / R / S keys |
|   unchanged.                                                                     |
+----------------------------------------------------------------------------------+
```

**3. QW-2 + MD-3 — Print window chip/form state and structure (H-03, M-02)**

```text
BEFORE - one scroll; the active chip conflicts with the open form
+------------------------------------------------------------------------------------+
| Print [x]                                                                          |
| Printer [Add printer]                                                              |
| ( Octo One . OctoPrint ) [Edit] <- active highlight stays on                       |
| [ Name: My printer ]                                                               |
| [ Type: Bambu Lab v ]                                                              |
| [ Access code ] [ Serial ] [ Test connection ]                                     |
+------------------------------------------------------------------------------------+
| Job [ Send to Octo One ]                                                           |
| Status progress, temperatures, controls <- below the fold                          |
| Webcam live / broken <- below the fold                                             |
| Temperatures, moves, queue... are in Farm <- last line of scroll                   |
+------------------------------------------------------------------------------------+
```

```text
AFTER - tabs; explicit form state; Send locked while a form is open
+------------------------------------------------------------------------------------+
| [ Print ] [ Printer setup ] [ Status & camera ]                                    |
+------------------------------------------------------------------------------------+
| Printer                                                                            |
| ( Octo One . OctoPrint ) ( Aquila . Moonraker ) [edit]                             |
| (chips are dimmed while a form is open; Save sets the active printer)              |
+------------------------------------------------------------------------------------+
| New printer (form title)                                                           |
| Name [ My printer ]                                                                |
| Type [ Bambu Lab v ]                                                               |
| [ Server / Access code / Serial fields ]                                           |
| [ Cancel ] [ Save printer ]                                                        |
+------------------------------------------------------------------------------------+
| Job [ Send to Octo One ] (disabled while the form is open)                         |
| Status & camera tab: progress, temperatures, pause/cancel, E-stop, webcam, history |
+------------------------------------------------------------------------------------+
```

**Preview legend before / after (QW-5)** — colour alone becomes colour + pattern + larger swatch:

```text
BEFORE  (dot) Outer wall   (dot) Inner wall   (dot) Gap fill   (dot) Solid layer
        (dot) Infill      (dot) Support      (dot) Travel
        all 10 px colour dots, identical shape; light-theme contrast 1.14-2.19:1

AFTER   Outer wall: solid yellow        Inner wall: diagonal hatch
        Gap fill: reverse hatch          Solid layer: dots
        Infill: crosshatch               Support: vertical bars
        Travel: thin dashed line, hidden by default (Show all toggle)
        swatches 14 px; preview stage stays dark in both themes
```

### 6.5 Competitive patterns to borrow (3–5)

1. **OrcaSlicer / Bambu Studio — named presets + colour-coded legend in one workspace.** Borrow: a Quality preset picker beside Printer/Material and a legend that stays one click away. Adapt: presets write the existing Common fields (Layer height, Infill, Supports, Adhesion) and mark changed values with the existing Reset pill; keep MeshSlice's engine-specific profile picker behind *Printer and engine…*.
2. **OrcaSlicer / Cura — persistent export and stage-ready actions.** Borrow: export is always in reach and Preview ends in a clear action. Adapt: the QW-1 *Export* split-button and *Export G-code* as the Preview primary action, reusing File-menu handlers.
3. **Tinkercad — a narrow first step with plain language.** Borrow: one obvious starting choice and guided starter content. Adapt: the empty-state card already exists; extend it with a 5-step first-project checklist on `samples/` (`overhang.stl`, `thin-plate.stl`) and let the first-run modal link to it instead of front-loading an OrcaSlicer download.
4. **Blender — viewport orientation conventions.** Borrow: view gizmo/presets and predictable keys. Adapt: Top/Front/Iso/Home buttons + keys `1/2/3/0` (QW-4), keep M/R/S/F/Home and the existing mouse map unchanged, add an axis compass in the corner; do not copy Blender's modal keymap.
5. **PrusaSlicer / Cura — settings search and "changed from default" visibility.** Borrow: searchable settings and visible deviations. Adapt: MeshSlice already has search and Reset pills — promote the search field and surface a count of changed settings per group tile, then keep *Show all OrcaSlicer settings* behind an explicit warning.

---

## 7. Proposed design system

The current app already has a good start: tokens in `base.css:6–72`, a stated type/space scale (`base.css:1–4`: text 12/14/16/20, space 4/8/12/16/24, radii 6/10), one Button and one Modal system. The proposal completes and enforces that base rather than replacing it.

### 7.1 Principles

1. One calm workbench: the 3D stage is the brightest, most colourful area; chrome stays quiet.
2. Every state has one owner: chips, forms, panels never show two conflicting states.
3. One primary action per mode; secondary actions are never styled like it.
4. Never encode meaning by colour alone (toolpath types, status dots, warnings).
5. Tokens only: no hex literals in component CSS or TSX.

### 7.2 Colour tokens (existing, with measured contrast)

Contrast measured from the hex values in `src/renderer/styles/base.css:6–72` (dark `:root` lines 6–38, light theme lines 40–72). Ratio = foreground on the stated surface; "boundary" = non-text contrast of a surface or border against `--panel`.

| Token | Dark hex | Light hex | Measured contrast (ratio, pair) | Notes |
|---|---|---|---|---|
| `--bg` | `#0c0f15` | `#eef1f6` | `--text` on bg: 16.16 / 14.24 | App background |
| `--stage` | `#101319` | `#dfe5ee` | `--text` on stage: 15.67 / 12.73; `--muted` on light stage **4.80** (lowest text pair) | Viewport background; proposal: keep the preview stage dark in both themes |
| `--panel` | `#131926` | `#ffffff` | `--text` on panel: 14.81 / 16.12 | Panels and dialogs |
| `--panel-2` | `#1a2233` | `#f3f6fa` | `--text` on panel-2: 13.40 / 14.87; `--muted`: 6.08 / 5.61 | Insets, table heads, hovered rows |
| `--border` | `#232d42` | `#d5dce7` | boundary vs panel: 1.28 / 1.38 | Decorative separators only |
| `--border-2` | `#2d3a54` | `#c0cad9` | boundary vs panel: 1.54 / 1.65; vs field: 1.52 / 1.65 | Input/control borders; below 3:1 for UI boundaries (L-03) → add `--field-border` |
| `--field` | `#141b28` | `#ffffff` | `--text` on field: 14.54 / 16.12 | Inputs, selects |
| `--btn` | `#1d2739` | `#ffffff` | `--text` on btn: 12.62 / 16.12 | Secondary buttons |
| `--btn-hover` | `#27344a` | `#e4eaf3` | `--text` on btn-hover: 10.55 / 13.33 | Hovered buttons and rows |
| `--text` | `#e6ecf6` | `#182132` | on panel: 14.81 / 16.12 | Body text |
| `--text-2` | `#c4d0e3` | `#35425a` | on panel: 11.28 / 10.10 | Secondary text |
| `--strong` | `#ffffff` | `#0d1626` | on panel: 17.58 / 18.11 | Headings, hover/active labels |
| `--muted` | `#93a1b8` | `#566378` | on panel: 6.72 / 6.08; on stage: 7.11 / 4.80 | Hints, meta, 12 px captions |
| `--link` | `#93c5fd` | `#1d5fd0` | on panel: 9.75 / 5.83 | Links, inline buttons |
| `--accent` | `#4f8cff` | `#2563eb` | on panel: 5.46 / 5.17 | Selection, focus ring, active state |
| `--accent-2` | `#38bdf8` | `#0369a1` | on panel: 8.20 / 5.93 | Informational accent |
| `--accent-btn` | `#356be0` | `#2563eb` | white text on accent-btn: **4.85 / 5.17** | Primary button; keep the white label |
| `--ok` | `#4ade80` | `#15803d` | on panel: 10.09 / 5.02 | Success text/dots |
| `--danger` | `#f87171` | `#c62828` | on panel: 6.35 / 5.62 | Error text |
| `--danger-text` on `--danger-bg` | `#fecaca` on `#2b1a20` | `#8f1d1d` on `#fdecec` | 11.42 / 7.79 | Error notices |
| `--warn` on `--warn-bg` | `#ffd166` on `#2b2313` | `#855300` on `#fff6df` | 10.77 / 6.03 | Warnings |
| `--veil-rgb` / `--overlay` | `8 11 17` / `rgba(4,7,12,.66)` | `235 239 246` / `rgba(30,41,59,.45)` | Not a text pair (busy veil / modal scrim; modal cards use `--panel` and `--shadow`) | Motion and overlay only |

**New semantic tokens to add (M-13):**

| Token | Dark | Light | Measured contrast (dark / light) | Replaces |
|---|---|---|---|---|
| `--estop` / `--estop-hover` | `#c62828` / `#a81f1f` | `#b91c1c` / `#991b1b` | white label on `--estop`: 5.62 / 6.47 | `misc.css:34–42` literals |
| `--sketch-selected` | `#fb923c` | `#c2410c` | vs stage: 8.22 / 4.09 | `dialogs.css:601–670` |
| `--webcam-bg` | `#0b0e14` | `#0b0e14` | not a text pair (image backdrop) | `dialogs.css:111` |
| `--status-ok` / `--status-warn` / `--status-info` | `#47c98a` / `#f0ad4e` / `#49a6ff` | `#15803d` / `#855300` / `#1d5fd0` | on panel: 8.36 / 9.03 / 6.85; light 5.02 / 6.49 / 5.83 | `base.css:304, 308, 311` |
| `--sim-ok` / `--sim-bad` | `#16a34a` / `#dc2626` | `#15803d` / `#b91c1c` | on panel: 5.33 / 3.64 (graphic, ≥ 3:1); light 5.02 / 6.47 | `dialogs.css:730–791`, `stage.css:406–408` |
| `--start-dot` | `#4ade80` | `#15803d` | vs stage: 10.67 / 3.96 | `stage.css:307` |
| `--boot-error` | `#fecaca` | `#8f1d1d` | vs bg: 13.26 / 7.85 | `base.css:461`, `index.html:14` |
| `--placeholder` | `#8795ad` | `#667085` | on field: 5.70 / 4.97 | new (L-03) |
| `--field-border` | `#5d7096` | `#75859c` | vs field: 3.47 / 3.76 | new (L-03) |

**Preview / feature palette (H-04):** keep the 12 hues as `--feature-*` tokens shared by renderer and legend, but add shape redundancy and fix theme contrast:

| Line type | Hex (both themes if stage stays dark) | Redundant pattern | Contrast vs dark `#101319` | Contrast vs light `#dfe5ee` (current) |
|---|---|---|---|---|
| Travel | `#4f6690` | thin dashed, hidden by default | 3.22 | 4.56 |
| Skirt | `#2ec4b6` | outer ring, solid | 8.58 | 1.71 ✗ |
| Brim | `#84cc16` | outer ring, diagonal hatch | 9.41 | 1.56 ✗ |
| Raft | `#10b981` | horizontal hatch | 7.33 | 2.00 ✗ |
| Inner wall | `#ff9f1c` | diagonal hatch | 9.06 | 1.62 ✗ |
| Outer wall | `#ffd166` | solid | 12.90 | 1.14 ✗ |
| Gap fill | `#f59e0b` | reverse hatch | 8.66 | 1.70 ✗ |
| Solid layer | `#ff7b54` | dots | 7.27 | 2.02 ✗ |
| Ironing | `#c084fc` | fine stipple | 7.04 | 2.09 ✗ |
| Prime tower | `#0ea5e9` | square grid | 6.71 | 2.19 ✗ |
| Infill | `#e0457b` | crosshatch | 4.70 | 3.12 |
| Support | `#a78bfa` | vertical bars | 6.83 | 2.15 ✗ |

Rule: do not render toolpaths on the light `--stage` until a per-theme palette is validated to ≥ 3:1 (WCAG 1.4.11) and separated by lightness (ΔL ≥ 15) for the most-used types. Recommended: preview stage is always dark (`#101319`) like most slicers, with the surrounding app following the light theme (QW-5). In that case only the dark-stage column applies.

### 7.3 Type scale

| Token | Size / line-height | Weight | Use |
|---|---|---|---|
| `label` | 11 px / 1.2, tracking 0.06em, UPPERCASE | 600 | Section overlines, panel group labels (limit to ≤ 2 per screen) |
| `caption` | 12 px / 1.35 | 400–500 | Meta, hints, units, chips, legend rows |
| `data` | 13 px / 1.35, tabular numerals | 500 | Stats, table cells, layer numbers, input values |
| `body` | 14 px / 1.4 | 400 | Default UI text and buttons |
| `heading` | 16 px / 1.3 | 600 | Panel and section titles, dialog section heads |
| `title` | 20 px / 1.25 | 700 | Empty-state title, modal titles, dialog headers |
| `display` | 24 px / 1.2 | 700 | Onboarding only (not in dense panels) |

Font: bundle **Inter** (variable woff2; the CSP at `index.html:8` already allows `font-src 'self' data:`) for cross-platform consistency; fallback `ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif` only as a graceful fallback. `font-variant-numeric: tabular-nums` for all statistics and numeric fields. No text below 11 px; body never below 12 px in dense tables.

### 7.4 Spacing, size and radius scale

- Base unit **4 px**. Scale: 2, 4, 8, 12, 16, 20, 24, 32, 48. Panel gutter 12; card inset 12–16; dialog padding 20–24; section gap 16; row gap 8.
- Control heights: 26 (small), 32 (default), 36 (primary/large); all hit targets ≥ 24×24 px and preferably 32×32 px (M-11).
- Radii: 4 (badge), 6 (controls, inputs, tiles), 10 (cards, dialogs), 999 (pills). Keep the existing 6/10 convention.
- Side panels: default 300 px left / 304 px right as today, but resizable (min 240, max 420) and remembered (MD-2).
- Elevation: modal scrim `--overlay` + shadow `--shadow`; no new shadow steps needed.

### 7.5 Icon set

- Keep the existing custom line-icon style; standardise on **16 px** (inline with text), **20 px** (toolbar, tool tiles, transform overlay), **24 px** (empty state, dialog headers), stroke **1.6 px**, round caps/joins, 20×20 viewBox grid.
- One `Icon` API: `<Icon name size label? />`; delete inline `<svg>` duplicates (L-02); `label` becomes `aria-label` and is required when no visible text is present.
- If a third-party set is allowed (Open Question 4), **Lucide** is the closest match to the current style (24 px grid, 2 px default stroke, permissive ISC licence); adopt via a thin wrapper, not direct imports across files.
- Tool tiles use ToolIcon 24 px above a 12 px label; active tile shows accent border + accent-soft background + 2 px left indicator (not colour alone: add the pressed state to `aria-pressed`).

### 7.6 Component states

| Component | Default | Hover | Active / Pressed | Selected | Disabled | Focus-visible |
|---|---|---|---|---|---|---|
| Button primary | `--accent-btn`, white text | lighter by 8 % (`color-mix`) | darker by 8 %, no lift | — | 45 % opacity, `cursor: not-allowed`, tooltip explains why | 2 px `--accent` ring, 2 px offset |
| Button secondary | `--btn`, `--border-2` border | `--btn-hover`, `--btn-hover-border` | `color-mix` accent 12 % | — | 45 % opacity + tooltip | same ring |
| Icon button | transparent, `--text-2` icon | `--panel-2` bg | accent 16 % bg | accent bg 20 %, `--strong` icon | 40 % opacity | same ring |
| Input / select | `--field`, 1 px `--border-2` | border `--btn-hover-border` | border `--accent` | — | 50 % opacity, no pointer | box-shadow 0 0 0 2px `--accent` (offset 0) |
| Chip | `--panel-2`, `--border-2` | `--btn-hover` | accent border | accent bg 18 %, `--strong` text | 50 % opacity | ring |
| Tool tile / sub-button | `--btn` | `--btn-hover` | accent 20 % bg, accent 75 % border (`layout.css:174–178` pattern) | same as active + `aria-pressed` | 40 % opacity, reason in tooltip | ring |
| Legend row | swatch + name + eye | `--panel-2` bg | — | hidden = 45 % opacity, eye-off, swatch loses colour (stripe) | — | ring; `aria-pressed` already present |
| Menu item / dialog button | transparent | `--panel-2` | accent 12 % | — | 40 % | ring |
| Notice | error: `--danger-bg` + `--danger-text`; info: `--panel-2` + `--text`; warn: `--warn-bg` + `--warn` | — | — | — | — | `role="alert"`/`role="status"` as today |

Motion: 120–160 ms ease for hover/overlay, 220 ms for camera/view presets; everything disabled under `prefers-reduced-motion` (existing support at `base.css:479–489`). Focus order: top bar → left panel → viewport overlay → stage → right panel → status bar; modals trap focus and return it (existing `Modal` already does this).

### 7.7 Content and language rules

- Sentence case everywhere; title case only for product names.
- Ellipsis "…" only for commands that open a dialog or window and need more input before they finish.
- One term per concept: *Slicer profile*, *Printer* (device), *Preview*, *Checks*, *Line types*, *Export*.
- Errors follow "what happened + why + one action": e.g. "The model is outside the bed. [Move to bed] [Fit view]".
- Numbers always show units (mm, °C, g, min); times as `1 h 42 min`; layer counts as `Layer 12 / 150`.

---

## 8. Open questions for me

1. **Who is the primary user for the next release?** Beginners coming from Tinkercad, slicer users coming from OrcaSlicer/PrusaSlicer, or existing CAD/mesh users? This decides whether the left panel and first-run flow optimise for simplicity (Tinkercad-like) or density (Orca-like), and how much weight learnability should carry in the next score.
2. **Is the Print window / Farm window split intentional for multi-printer users?** Should Print remain a quick-send dialog and Farm the full command centre, or should both merge into one "Print & Export" step in a top-level workflow stepper (LG-2)?
3. **Should the built-in engine be the first-run default** (with Orca offered as an upgrade for final prints), or should OrcaSlicer stay the primary path as in `00-slicer-setup.png`? This affects QW-9 and the download experience.
4. **May we add small dependencies for UI quality** — a Lucide icon package and a bundled Inter font (woff2)? If the answer is no, the design system stays on the existing custom icons and system font stack.
5. **Is Windows a first-class target for this cycle?** On macOS the native File menu is in the system menu bar (less discoverable in-window); on Windows/Linux the menu sits in the window, which changes the urgency of QW-1 and would justify a Windows screenshot pass in the next audit.
