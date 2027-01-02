# MeshSlice Studio

Repair, reshape, slice, and print from one local app, with no account.

MeshSlice Studio prepares 3D models for printing. Import or draw a model, fix and change it, lay it out on the plate, slice it, send it to your printer and watch the print, all in one window. It works with OctoPrint, Klipper (Moonraker), local PrusaLink and, as an experiment, Bambu Lab printers on your network.

**OrcaSlicer** does the slicing and runs in the background; MeshSlice Studio installs it for you on the first start. **PrusaSlicer** is the second choice. A built-in engine makes quick previews.

- **[User guide](docs/user-guide.md)**: every tool, printers, the queue, updates and known limits
- **[Developer guide](docs/developer-guide.md)**: build, test, package and sign the app

> The app was tested with simulated printers only, not yet with real ones. Stay at the printer for your first prints.

Before a stable release, each printer type is checked with real hardware. See the [hardware validation checklist](docs/hardware-validation.md).

## Download

Get the latest build from the [Releases page](https://github.com/cabluvsmkm2009-source/MeshSlice/releases/latest).

Pick the file for your computer on that page:

- **Windows (x64):** `MeshSlice-<version>-win-x64-setup.exe`
- **Linux (x64):** `MeshSlice-<version>-linux-x64.run`
- **macOS 13 or later, Apple Silicon:** `MeshSlice-<version>-mac-arm64.dmg`
- **macOS 13 or later, Intel:** `MeshSlice-<version>-mac-x64.dmg`

The same page has `.zip` files for each system, and a `.tar.gz` file for Linux.

The builds are not signed yet, so Windows and macOS warn on the first start. The user guide shows [how to open the app](docs/user-guide.md#install). The Mac app 0.6.0 cannot update itself: install a newer version once by hand.

## What is new in 0.8.7

- **Repair mesh panel.** **Repair mesh** under **Edit** opens a panel with the mesh checks, the repair status and the fixes that ran. **Repair mesh** in **Checks** runs the same repair. Use **Weld cracks** or **Rebuild surface** when a simple repair is not enough. With several models on the plate, **Repair all** fixes the broken ones and keeps the clean ones. Repair checks its result and retries with a new surface when needed.
- **Slice anyway.** An open model that cannot be repaired on import shows an error with a **Slice anyway** button. It closes a copy for slicing when the geometry engine accepts it, and Preview shows a warning about the remaining mesh faults. Slice now goes ahead when the geometry engine accepts the solid, even if the mesh check still finds faults.
- **Plate warnings and fix buttons.** A model that is off the plate or too big shows a warning that follows the model and clears when it fits again. Messages that stop a slice can fix the problem and slice again for one plate or all plates.
- **Progress and checks.** A progress bar shows slice progress at the bottom of the window. **Show layers** in the **Checks** panel cuts the models at a layer height in Model mode. **Simulate print** starts at 10× and lets you pick the speed. Errors and warnings stay until you close them or fix the problem; other messages close after a few seconds.

## What was new in 0.8.6

- **Clean release notes.** The update prompt and the Updates window show the release notes as clean text: bold section names and bullet items, with no `**` or `-` markers. Long notes scroll in a small box.

## What was new in 0.8.5

- **Updates are signed.** From 0.8.5 on, the app reads an update only when it carries the maker's signature. Older copies still update without that check.
- **Phone view uses Tailscale only by default.** Install [Tailscale](https://tailscale.com) on this computer and your phone, sign in on both, and scan the code. A button in the phone panel allows an unencrypted link on your home network.
- **Files larger than 1 GB are refused** before the app reads them.
- **Bambu Lab printers:** the app checks the printer's security certificate before it sends your access code or a file.
- **Also fixed:** an update download that stops ends with a message, saving keeps the old file when a temporary file cannot be made, only known web links open, and a start-up problem shows a clear message.

## Build it yourself

You need [Bun](https://bun.sh).

```bash
bun install
bun run build
bun run start
```

## License

MeshSlice Studio is MIT licensed; see [LICENSE](LICENSE). It is built with Electron, React, Three.js and these parts:

- [Manifold](https://github.com/elalish/manifold): solid geometry
- [OpenCascade](https://github.com/Open-Cascade-SAS/OCCT) 8 (LGPL-2.1) through [replicad](https://github.com/sgenoud/replicad) (MIT): CAD parts
- [occt-import-js](https://github.com/kovacsv/occt-import-js) 0.0.23 with OpenCascade (LGPL-2.1): STEP import
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT): the camera check for failed prints, and reading the picture in Fix this print

Their license files are in the `dist` folder next to the `.wasm` files. OrcaSlicer, PrusaSlicer and the [Obico](https://github.com/TheSpaghettiDetective/obico-server) detection model are AGPL-3.0. They are not part of MeshSlice Studio and are downloaded unchanged from their own projects when you ask for them.

The numbers in `src/core/pictureModel.ts` were learned from the [pictures of failed prints](https://huggingface.co/datasets/DasKunststoffZentrumSKZ/Errors_Additive_Manufacturing_Plattform_Cam) by Das Kunststoff-Zentrum SKZ. That one file is licensed CC BY-SA 4.0, like the pictures. The image model it works with is [CLIP](https://github.com/openai/CLIP) by OpenAI, downloaded when you ask for it.
