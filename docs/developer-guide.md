# Developer guide

How to build, test, package and sign MeshSlice Studio. For using the app, see the [user guide](user-guide.md).

- [Commands](#commands)
- [Where things are](#where-things-are)
- [Checks](#checks)
- [Batch slicer](#batch-slicer)
- [Packages](#packages)
- [Code signing](#code-signing)
- [Release and update feed](#release-and-update-feed)
- [How it works inside](#how-it-works-inside)
- [Real-hardware checklist](#real-hardware-checklist)

## Commands

The project uses [Bun](https://bun.sh).

```bash
bun install
bun run build         # renderer -> dist/, Electron main -> dist-electron/
bun run start         # open the built app
bun run dev           # Vite dev server + Electron with hot reload
bun run lint          # code rules and formatting (bun run format fixes what it can)
bun run typecheck
bun test              # geometry, slicing, project files and store
bun run test:coverage # the same tests with coverage; fails below the limit in scripts/coverage-check.ts
bun run smoke         # build, add a box, slice, check the result
bun run ui-check      # Farm and Print windows with mock printers and cameras
bun run path-check    # the whole path on simulated printers, then faults on purpose
bun run speed-check   # models of 500,000 and 1 million triangles: time, freezes, memory
bun run orca-compare  # 20 models: OrcaSlicer directly against OrcaSlicer through the app
bun run batch -- --help
```

`bun run start -- --remote-debugging-port=9222` opens the app with the Chrome DevTools port on. Sample models are in `samples/`; `bun run scripts/make-samples.ts` makes them again.

## Where things are

| Folder | Holds |
| --- | --- |
| `src/core/` | Geometry, slicing, file formats and print rules. No window code, so tests can run it directly. |
| `src/renderer/` | The window: React components, the 3D view and the store. The store is split by topic (`store-*.ts`). |
| `src/shared/` | Types that the window and the main process both use. |
| `electron/` | The main process: files, slicer programs, printers, updates. Handlers are split by topic (`ipc-*.ts`). |
| `scripts/` | Build, package, live checks and the batch slicer. |
| `tests/` | Unit tests. |

The lint rules are in `biome.json`. A function may have at most 300 lines.

## Checks

GitHub Actions runs `.github/workflows/ci.yml` on every push and pull request:

- **Linux:** lint, typecheck, `bun audit`, tests with coverage, build, the live checks, the speed check and the packages.
- **Windows, Apple Silicon and Intel Macs:** tests and live checks.
- **Pinned tools:** CI pins Bun by version and the actions by commit. Raise them in a change of their own.
- **Dependencies:** `bun audit` fails on known problems in the packages. Dependabot (`.github/dependabot.yml`) opens weekly changes for the Bun packages and the GitHub Actions.
- **Deferred major upgrades:** Vite 8, plugin-react 6, esbuild 0.28, TypeScript 7 and Manifold 4 stay on their current major versions for now. Move each one in its own pull request, because each touches the build or the geometry kernel. Each of those pull requests needs the full live checks: `smoke`, `ui-check`, `path-check` and `speed-check`.
- **Coverage:** `bun run test:coverage` runs the tests with coverage and fails below 90% of lines or functions, set in `scripts/coverage-check.ts`.
- **Installed app:** live checks on the copy that the Windows and Linux installers put in place, with a fresh OrcaSlicer download.

The live checks (`smoke`, `ui-check`, `path-check`, `speed-check`) start the real app with a temporary data folder, so your own settings are not touched. They end with code 1 when something fails. Two options work with all of them: `-- --no-build` uses the files that are already built, and the variable `MESHSLICE_APP` points to the program file of a packaged or installed app.

**`smoke`** slices a box, checks the G-code and preview, draws a CAD bracket with the mouse, changes its first sketch, exports STEP and reads that file back. It also repeats a hole, cuts a thread and joins two parts.

**`ui-check`** checks that every panel opens, typed settings, dropped files, settings search, keys, text size and contrast in both themes, printer setup, layout, slicing of all plates, phone alerts, maintenance, the queue, automatic start, history Retry, locked controls, live-stream errors and token storage against a local mock server. `-- --keep-shots` keeps the screenshots in a temporary folder, `-- --shots <dir>` in one you choose.

**`path-check`** imports (bad files too), repairs, slices, queues, sends, watches, pauses and stops with three simulated printers. It answers the question about closing the window, and opens the app a second time. Then it breaks things: a lost connection, an upload cut in the middle, the app killed during a print and during an upload, unsaved work that is damaged, and a full disk (macOS only). `-- --slicer <program>` slices with your OrcaSlicer. `-- --download-orca` gets OrcaSlicer through the setup window first (about 400 MB, into a temporary folder). It also crashes the window on purpose and cancels a slice.

**`update-check`** installs a version, lets the app download and install a newer one from a feed on the same computer, and checks that every file was replaced and the new app opens by itself. It changes the installed app, so it runs only in GitHub's checks (Windows and Linux): from the published version to this code, and from this code to a newer version.

**`speed-check`** fails when an import of 500,000 triangles takes over 5 s, the window stops for over 0.2 s, or the app needs over 2.5 GB.

- `-- --slicer <program>` also measures the time added to OrcaSlicer (limit 5 s).
- `-- --slack 3` multiplies the time limits for a slow computer. `-- --size 500k` checks only the smaller model.
- `-- --explain` names the code that ran during each long freeze. `-- --report` prints the numbers and never fails.
- Without a graphics card, drawing alone can take longer than the limit. The check then judges only the time of the app's own code, and prints the whole freeze next to it.

**`orca-compare`** slices 20 models on five printers with OrcaSlicer's command line and through MeshSlice Studio, and compares layers, time and filament (limit 1%). OrcaSlicer places seams by the order of the triangles in a file, so travel time can change a little. Fuzzy skin is random, so those models differ from run to run.

## Batch slicer

`bun run batch` slices files with the built-in engine and no window.

```bash
bun run batch -- part.stl other.obj --out jobs --layer-height 0.16 --support --post fix.js
```

- **Inputs:** `.stl`, `.obj`, `.3mf` (first plate) or a MeshSlice project (active plate).
- **Outputs:** `<name>.gcode` and one summary line for each input. Resin settings write a `.resin.zip` mask job.
- **Settings:** `--settings` reads a MeshSlice settings or project file, a PrusaSlicer `.ini` or an OrcaSlicer profile. `--set key=value`, `--layer-height`, `--infill`, `--support` / `--no-support` and `--raft` / `--no-raft` replace single values.
- **Scripts:** `--post` runs your file with two arguments, the G-code to read and the G-code to write. It can read `MESHSLICE_STATS`, `MESHSLICE_SETTINGS` and `MESHSLICE_NAME`. `.js` and `.ts` run with bun, `.py` with python3, `.sh` with sh, and other files directly. It does not work with resin jobs.

## Packages

```bash
bun run build
bun run package    # -> release/
```

`bun run package` runs on macOS or Linux. It downloads the official Electron archive for each system and keeps it (`~/Library/Caches/meshslice-electron-dist` or `~/.cache/meshslice-electron-dist`). It writes:

- **Windows:** a setup program made with NSIS (downloaded and kept too) and a zip.
- **Linux:** a `.run` installer, a `.tar.gz` and a zip.
- **macOS:** a dmg and a zip for Apple Silicon and for Intel, only when it runs on a Mac.
- **`latest.json`:** the update feed.

## Code signing

Builds are unsigned unless you set the variables below before `bun run package`. A partial setup stops the run, so a release is never unsigned by mistake. No certificate ships with the project.

**macOS** needs a paid Apple Developer membership and a *Developer ID Application* certificate in the keychain. Save the notarization login once with `xcrun notarytool store-credentials meshslice`; it keeps the Apple ID, team ID and app-specific password in the keychain.

- `MESHSLICE_MAC_IDENTITY`: the certificate name, for example `Developer ID Application: Your Name (TEAMID)`.
- `MESHSLICE_MAC_NOTARY_PROFILE`: the saved login name, for example `meshslice`.

**Windows with Azure Artifact Signing** works from macOS, Linux or Windows. Install the Azure CLI and [jsign](https://ebourg.github.io/jsign/), and run `az login` first.

- `MESHSLICE_AZURE_SIGN_ENDPOINT`: the region address, for example `eus.codesigning.azure.net`.
- `MESHSLICE_AZURE_SIGN_ACCOUNT` and `MESHSLICE_AZURE_SIGN_PROFILE`: the signing account and certificate profile names.

**Windows with a certificate file** uses `signtool` (Windows SDK) or `osslsigncode` (macOS and Linux).

- `MESHSLICE_WIN_CERT`: path to a `.pfx` or `.p12` code signing certificate.
- `MESHSLICE_WIN_CERT_PASSWORD`: its password.
- `MESHSLICE_WIN_TIMESTAMP_URL`: optional timestamp server (default `http://timestamp.digicert.com`).

No build has been signed with a real certificate yet, so the first signed release needs a check on a clean Mac and a clean Windows PC.

### Signing in CI

`.github/workflows/release.yml` signs the packages when these repository secrets are present; without them the build stays unsigned. Do not commit certificates or passwords.

- **macOS:** `MESHSLICE_MAC_IDENTITY`, `MESHSLICE_MAC_NOTARY_PROFILE`, `MESHSLICE_MAC_CERT_P12_BASE64`, `MESHSLICE_MAC_CERT_P12_PASSWORD`, `MESHSLICE_NOTARY_APPLE_ID`, `MESHSLICE_NOTARY_TEAM_ID`, `MESHSLICE_NOTARY_PASSWORD`. The workflow imports the `.p12` into a temporary keychain, stores the notary login, packages, and removes the keychain.
- **Windows:** `MESHSLICE_WIN_CERT_PFX_BASE64` and `MESHSLICE_WIN_CERT_PASSWORD`. The Linux runner decodes the PFX and sets `MESHSLICE_WIN_CERT` for `osslsigncode`.

After mounting the draft DMG on a Mac, or with the Windows installer on a Windows PC, verify the signatures:

```bash
# macOS, after mounting the draft DMG
codesign --verify --deep --strict --verbose=2 "/Volumes/MeshSlice Studio/MeshSlice Studio.app"
spctl -a -vv "/Volumes/MeshSlice Studio/MeshSlice Studio.app"
# Windows, with signtool in PATH
signtool verify /pa /v MeshSlice-<version>-win-x64-setup.exe
```

## Release and update feed

`latest.json` holds the version from `package.json`, the notes from `MESHSLICE_RELEASE_NOTES`, the publish time, and for each system (`win-x64`, `linux-x64`, `mac-arm64`, `mac-x64`) an address, the size and the SHA-256:

```json
{
  "version": "0.8.1",
  "notes": "...",
  "publishedAt": "2026-...",
  "assets": { "win-x64": { "url": "./MeshSlice-0.8.1-win-x64-setup.exe", "sha256": "<64 hex digits>", "size": 123 } }
}
```

- Installed copies read `https://github.com/cabluvsmkm2009-source/MeshSlice/releases/latest/download/latest.json`, so **a published release is offered to everyone at once**. Upload to a draft first and compare the checksums.
- Addresses may be relative to the feed. The feed and every download must use `https://`; plain `http://` works only for `localhost` and `127.0.0.1`.
- The app keeps a download in `updates/` in its data folder only when the SHA-256 is right and the file is at most 500 MB.
- A small helper waits until the app has closed. Then it runs the Linux `.run` file with `sh`, or replaces the Mac app from the dmg, deletes the download and starts the new version. On Windows it only starts `Setup /S /UPDATE` and ends, because it runs from the `MeshSlice.exe` that Setup must replace. Setup waits up to 30 seconds until that file is free, installs, and opens the app. After a failure it writes `update-failed.json` and opens the old version, which shows the reason.
- Copies up to 0.8.4 start `Setup /S` and wait for it. Setup sees that, starts itself again and ends the old helper. Keep this part of `scripts/installer.nsi` as long as such copies may exist.

### Signing the update feed

From 0.8.5 on, the app reads `latest.json` only when `latest.json.sig` next to it holds a signature from a key it knows (Ed25519, `UPDATE_PUBLIC_KEYS` in `electron/feed-signature.ts`). This also covers the installers, because their checksums are in the feed. Older copies ignore the signature and still update.

- **Once:** `bun run update-key create <key file>` asks for a password and writes the key file, and its public half to `<key file>.pub`. Keep the key file outside the project, and keep a copy of it and the password in two safe places. Put the public half in `UPDATE_PUBLIC_KEYS`.
- **For each release:** `bun run update-key sign <key file> <folder>/latest.json`, then upload `latest.json` and `latest.json.sig` together with the packages. Every change to `latest.json` needs a new signature.
- **A new key:** add its public half to the list, publish that version signed with the old key, and use the new key from the next version on. **A lost key** cannot be replaced: copies in use then refuse every update, and people have to install the next version by hand.
- A feed address of your own needs the same signature.

### Publishing a release and rollback

GitHub Actions runs `.github/workflows/release.yml` by hand on the commit to release. It checks the tag against `package.json`, runs `bun audit`, lint, typecheck and the tests, builds the Windows and Linux packages on Ubuntu and the macOS packages on macOS, makes `latest.json` from all four systems, signs it, and makes a **draft** release. It needs two repository secrets: `MESHSLICE_UPDATE_KEY_FILE` (the text of the key file from `bun run update-key create`) and `MESHSLICE_UPDATE_KEY_PASSWORD`.

The job summary lists the SHA-256 of every file. Compare them, try the packages on a clean Mac and a clean Windows PC when the build has changed, then publish the draft on the releases page. Installed copies see a version only after you publish. The build is signed only when the code-signing secrets are present (see **Code signing** and **Signing in CI**).

Before you publish, check that the draft has the signed feed:

```bash
gh release view <tag> --json assets --jq '.assets[].name'
```

The list must include `latest.json`, `latest.json.sig` and the packages. Do not publish a draft without `latest.json.sig`: copies from 0.8.5 on refuse an unsigned feed.

**Rollback** when a published release is bad:

1. Make the previous good release the latest: `gh release edit v0.8.5 --latest`, or Releases → the good release → **Set as latest**. Copies that have not updated read `releases/latest/download/latest.json`, so they get the old signed feed again. Do not delete the good release or its files.
2. Copies that already installed the bad version do not go back to a lower version. Fix the problem, raise the version and run the workflow again (for example `0.8.7`).
3. Delete the bad release only after step 1: `gh release delete v0.8.6 --yes`. A bad draft never reached users; delete it and run the workflow again.
4. Never change `latest.json` after signing. Sign it again and upload `latest.json` and `latest.json.sig` together.

## How it works inside

**Slicer programs.** `electron/slicer-download.ts` pins the versions and checksums: OrcaSlicer 2.5.4 on all systems, PrusaSlicer 2.9.8 on Windows and macOS, and PrusaSlicer 2.8.1 on Linux, the last one with a Linux AppImage. Downloads go to `slicers/` in the data folder.

- OrcaSlicer gets the plate as one 3MF file and machine, process and filament profiles as JSON (`--slice 0 --outputdir ... --load-settings ... --load-filaments ...`).
- PrusaSlicer gets one `.ini` profile (`--export-gcode --load ... --output ...`) and one placed STL for each object, or a 3MF plate when there are several colors, object settings or support blockers.
- In a 3MF, painted triangles use `paint_color` and `paint_supports` for OrcaSlicer and Bambu Studio, and `slic3rpe:mmu_segmentation` and `slic3rpe:custom_supports` for PrusaSlicer (4 = add support, 8 = block it).

**Built-in engine.** It runs in a worker. It writes `G21`, `G90` and `M83` right after the start G-code, one tool number for each color, and `SET_PRINT_STATS_INFO` layer numbers for Klipper. The header notes what it used, for example `prime_tower=1`, `variable_layer_height=1 bands=<n>` and `height_ranges=<n>`.

**Printers.** The status is read every 4 seconds.

- **OctoPrint:** `POST /api/files/local` with `print=true`; direct commands as G-code.
- **Moonraker:** `POST /server/files/upload`, then `POST /printer/print/start`. A WebSocket (`/websocket`) asks for an early refresh.
- **PrusaLink:** `/api/v1/status`, `/api/v1/job` and `/api/v1/storage`; `PUT` to upload, `POST` to start, `PUT` to pause and resume, `DELETE` to cancel.
- **Bambu Lab:** MQTT and FTPS on the local network, from community documentation. The maker does not publish the protocol.
- **Spoolman:** `PUT /api/v1/spool/{id}/use` with `use_weight`.

**CAD parts.** A part is a list of steps (`src/core/cadPart.ts`) that `electron/cad-kernel.ts` builds with OpenCascade in its own process. Faces have names that come from the step that made them, so later steps find them again. A pattern repeats the solid that its step added or cut. A combine step holds a copy of the other part's steps and its place. OpenCascade often fails on a long helix in one piece, so a thread uses one piece for each turn, and the result is checked against the expected volume.

**3D view without a graphics card.** `electron/main.ts` sets Chromium's `enable-unsafe-swiftshader` switch for every window, so computers without a usable graphics card (remote desktops, virtual machines, old drivers) still draw the 3D view, in software. Chromium calls this switch unsafe for pages from strangers, because the software renderer is not built to be safe against hostile web pages. Here the window shows only the app's own page: navigation and redirects to other addresses are blocked, new windows are denied, webviews cannot be attached, the CSP allows scripts only from the app (`script-src 'self' 'wasm-unsafe-eval'`), and the page runs sandboxed with context isolation. The switch stays on for all windows because the graphics card is not known for sure before the app starts.

**A crashed window.** The page also watches the printers and starts the queue, so `electron/main.ts` loads it again after a crash. After a second crash within a minute it asks first.

**Problem log.** `electron/problem-log.ts` writes errors of the main process and of the page, and crashed windows, to `logs/problems.log` in the app data folder, without keys and without the name of the home folder. At 500 kB it starts a new file and keeps one old one.

**Print outcomes.** `electron/outcomes.ts` keeps each outcome in `<id>.json` and its G-code in `<id>.gcode`, so a list does not load the G-code.

**Phone.** `electron/phone.ts` serves the phone view on the local addresses, Tailscale's too. `electron/alerts.ts` posts alerts to an ntfy topic with a random name, kept sealed.

**OrcaSlicer's own settings.** `electron/orca-settings.ts` reads the list from the user's own OrcaSlicer: it slices a tiny block and reads the settings at the end of the G-code. `sanitizeExtra` in `src/core/orcaExtra.ts` drops settings that could run a program or reach a printer.

**Private data.** Printer keys and Obico tokens are sealed with the system keychain (Electron safeStorage). The keychain entry is named after the app name (`MeshSlice Safe Storage`), so the root `package.json` and the packaged app both set `productName` to `MeshSlice`. With another name in a dev run, the packaged app cannot read keys saved there. On Linux the plain-text `basic_text` store is refused. A printer key goes only to the printer's own address. A redirect is an error for a command, because following it would turn the command into a plain read.

**Files.** A project is JSON with base64 meshes, packed with gzip when that is smaller. Every save writes a new file first and then replaces the old one. Unsaved work goes to `recovery.meshslice` 2.5 seconds after a change, and at least every 10 seconds. A copy that cannot be opened becomes `recovery-failed-<time>.meshslice`.

## Real-hardware checklist

A mock server is not a real printer. Run this with each printer on your network.

- [ ] **OctoPrint:** add the printer with its address and API key and click **Test connection**. Check status and temperatures, send a small model, and try pause, resume and cancel. With the printer clear, test a temperature, fan, speed, home and one small move. Check that motion controls lock during a print.
- [ ] **Moonraker:** the same, and check the layer count. Klipper uses its own macros for calibration.
- [ ] **PrusaLink:** check status and temperatures, upload a small file, then pause, resume and cancel.
- [ ] **Bambu Lab:** add the IP address, LAN access code, serial number and model. Check state, temperatures, layer, time left, AMS slots and, on an A1 or P1, the camera. Send a small model with **Bambu Connect**, start it there and check that a history job opens. With LAN Only Mode and Developer Mode on, start one from MeshSlice Studio with the right filament slot, then pause, resume and cancel.
- [ ] **Failed print check:** watch a good print to the end and check that it is not paused. Then let a small print fail on purpose and check that it is paused.
- [ ] **Phone view:** turn it on, scan the code, then pause and stop a print from the phone.
- [ ] **Filament spools:** link a spool, finish one print and stop another half way. Compare the filament left with a scale.
- [ ] **Automatic bed clearing:** only with clearing hardware. Stay at the printer for the first runs.
- [ ] **Camera:** enter the snapshot address and the live stream address. Check that the live picture moves and the snapshot below it updates.
- [ ] **Keychain:** save a printer with its API key, restart the app and check that it still connects.
