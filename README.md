# MeshSlice Studio

Repair, reshape, slice, and print from one local app, with no account.

MeshSlice Studio prepares 3D models for printing. Import or draw a model, fix and change it, lay it out on the plate, slice it, send it to your printer and watch the print, all in one window. It works with OctoPrint, Klipper (Moonraker), local PrusaLink and, as an experiment, Bambu Lab printers on your network.

**OrcaSlicer** does the slicing and runs in the background; MeshSlice Studio installs it for you on the first start. **PrusaSlicer** is the second choice. A built-in engine makes quick previews.

- **[User guide](docs/user-guide.md)**: every tool, printers, the queue, updates and known limits
- **[Developer guide](docs/developer-guide.md)**: build, test, package and sign the app

> The app was tested with simulated printers only, not yet with real ones. Stay at the printer for your first prints.

## Download

Version 0.8.1 is on the [Releases](https://github.com/cabluvsmkm2009-source/MeshSlice/releases/tag/v0.8.1) page.

- **Windows (x64):** [MeshSlice-0.8.1-win-x64-setup.exe](https://github.com/cabluvsmkm2009-source/MeshSlice/releases/download/v0.8.1/MeshSlice-0.8.1-win-x64-setup.exe)
- **Linux (x64):** [MeshSlice-0.8.1-linux-x64.run](https://github.com/cabluvsmkm2009-source/MeshSlice/releases/download/v0.8.1/MeshSlice-0.8.1-linux-x64.run)
- **macOS (Apple Silicon):** [MeshSlice-0.8.1-mac-arm64.dmg](https://github.com/cabluvsmkm2009-source/MeshSlice/releases/download/v0.8.1/MeshSlice-0.8.1-mac-arm64.dmg)
- **macOS (Intel):** [MeshSlice-0.8.1-mac-x64.dmg](https://github.com/cabluvsmkm2009-source/MeshSlice/releases/download/v0.8.1/MeshSlice-0.8.1-mac-x64.dmg)

The builds are not signed yet, so Windows and macOS warn on the first start. The user guide shows [how to open the app](docs/user-guide.md#install). The Mac app 0.6.0 cannot update itself: install a newer version once by hand.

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
