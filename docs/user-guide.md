# User guide

How to use MeshSlice Studio, what each tool does, and what it cannot do.

- [Install](#install)
- [Your first print](#your-first-print)
- [The window](#the-window)
- [Bring in a model](#bring-in-a-model)
- [Arrange the plate](#arrange-the-plate)
- [Change a model](#change-a-model)
- [Draw CAD parts](#draw-cad-parts)
- [Check before slicing](#check-before-slicing)
- [Slice](#slice)
- [Preview](#preview)
- [Print](#print)
- [Print farm and queue](#print-farm-and-queue)
- [Save, open and recover](#save-open-and-recover)
- [Updates](#updates)
- [Known limits](#known-limits)
- [When something goes wrong](#when-something-goes-wrong)

## Install

The builds are not signed yet, so your system warns on the first start.

**Windows (x64).** Run the setup file. It installs for your user only, without admin rights. If SmartScreen warns, click **More info**, then **Run anyway**. On the **Shortcuts** page, choose if you want a desktop icon; later updates keep that choice.

**Linux (x64).** Run `sh MeshSlice-<version>-linux-x64.run`. It installs to `~/.local/share/MeshSlice`, adds a menu entry and asks about a desktop icon. `--uninstall` removes it again and leaves your own files in that folder. If the app stops with a sandbox error, start it with `./meshslice --no-sandbox`. On Ubuntu, OrcaSlicer also needs `sudo apt install libopengl0 libwebkit2gtk-4.1-0`.

**macOS 13 or later.** Open the dmg, drag MeshSlice Studio to **Applications** and open it. When macOS says it could not verify the app:

1. Click **Done**, not **Move to Trash**.
2. Open **System Settings**, then **Privacy & Security**, and scroll to **Security**.
3. Click **Open Anyway** and confirm. The button stays for about an hour after you tried to open the app.

On older macOS, right-click the app and choose **Open**.

## Your first print

1. **Set up slicing.** On the first start, a window downloads OrcaSlicer or finds your copy, and asks for your printer. This needs internet once.
2. **Import a model.** Drop its file anywhere on the window, or click **Import**.
3. **Place it.** Use **Move**, **Rotate** and **Scale** at the top left of the view, or type exact numbers next to them.
4. **Slice.** Check the layers in the preview.
5. **Print.** Click **Print…**, add your printer, click **Test connection**, then **Upload and print**.

Stay at the printer for the first prints. MeshSlice Studio has been tested with simulated printers only.

## The window

- **Top bar:** Import, Save, Undo, Redo, recent projects, Model and Preview, the printer status, Farm, Print, Checks and Slice. **Emergency stop** shows there while an OctoPrint or Klipper printer is busy.
- **Left menu:** the plates and models are always at the top. Below them are four tiles, **Add**, **Arrange**, **Edit** and **CAD**. Click a tile to see its items. The tab at the edge hides the menu.
- **Right menu:** the slicer settings. The common ones are always in view; the rest are in six groups, one tile each. Type a name in **Search settings** to find one in any group.
- **Bottom bar:** mouse help, the list of shortcuts, and **Preferences**, with the window colors (dark, light, or the same as your computer) and the drag speed. Messages show here too. An error or a warning stays until you close it or the problem is fixed.
- **File menu:** import, open, save and export. **Help menu:** the version and updates.

In the view, left-drag turns, right-drag pans and the wheel zooms. Click the view to give it the keyboard. The arrow keys turn the view, Shift with the arrow keys moves it, and **+** and **-** zoom in and out.

In a small window, the left menu closes while you look at the preview.

When you close the window, the app asks what to do. **Send to taskbar** (on a Mac, **Keep in menu bar**) hides the window and keeps the app and your plate open. Click its icon by the clock or in the menu bar, or open the app again, to bring the window back. **Close** ends the app. With unsaved changes, the question says so.

If you open the app again while its window is on screen, it asks if you want to close that window and open a new one.

A tool turns on when you click it. Click it again, press Escape or pick another tool to stop it. Its settings show in the menu and in the bar at the bottom of the view.

Press **?** to see all keys in the app. They rest while a window is open or you type.

| Key | Does |
| --- | --- |
| Ctrl/Cmd+I, Ctrl/Cmd+O, Ctrl/Cmd+S | Import models, open a project, save the project |
| Ctrl/Cmd+Enter | Slice the plate |
| P | Switch between Model and Preview |
| Ctrl/Cmd+P, Ctrl/Cmd+Shift+P | Open the Print window, the Farm window |
| M, R, S | Move, Rotate, Scale |
| Ctrl/Cmd+F | Search the slicer settings |
| Ctrl/Cmd+A | Select all models |
| Home | Reset the view |
| Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z | Undo, redo (up to 60 steps) |
| Ctrl/Cmd+D | Copy the selected models |
| Delete | Remove the selected models |
| F | Show the selected models in full view |
| Arrow keys, Shift+arrow keys | Turn the view, move the view |
| +, - | Zoom the view in and out |
| Shift-click | Add to the selection |
| Escape | Stop the running tool |
| Space | Play or pause the print simulation |
| Ctrl/Cmd+, | Open the preferences |

## Bring in a model

Small mesh problems are repaired on import: holes, flipped triangles and fine cracks. A badly damaged mesh gets a new surface, and the message says how small the lost details are. An open mesh that cannot be repaired on import shows an error with a **Slice anyway** button. It closes a copy for slicing (fills holes, then builds a new surface if needed) when the geometry engine accepts it; Preview shows a warning about the remaining mesh faults. A flat mesh that cannot become a closed solid is refused.

MeshSlice Studio refuses model and G-code files larger than 1 GB before it reads them.

- **STL and OBJ** come in as meshes.
- **3MF** keeps positions and colors. Projects from OrcaSlicer, Bambu Studio and PrusaSlicer also keep paint, object settings, and negative and modifier parts. Your plate and settings stay as they are.
- **STEP** keeps true curves, so you can go on with the CAD tools. The steps made in the other program are not in the file. Parts keep their names and layout.
- **SVG** logos become a solid. Set the width and thickness under **Add › SVG logo**. Only filled shapes count; strokes and text are left out.
- **OpenSCAD** files are rendered by your own OpenSCAD program. Set its path and parameters (`name=value; name=value`) under **Add › OpenSCAD**.

The **Add** group also has simple shapes, a part library, text with your own fonts (TTF, OTF, WOFF), and test prints for flow, temperature, retraction, bridges and more. Add one test print for each plate. The tests suggest settings; they do not measure your printer.

## Arrange the plate

- **Select** one model with a click, more with Shift-click, or drag a box with the **Select** tool.
- **Drag speed**, in **Preferences**, sets how far a drag moves the model. In **Scale**, the lock keeps the sizes in proportion.
- **Auto-arrange**, **Center**, **Drop to bed**, **Lay flat** (click the face that goes down) and **Auto-orient** (least overhang) place models for you.
- If a model is off the print plate or too big for the build volume, a warning shows at the bottom and follows the model. It clears when the models fit again. **Move onto plate** moves the models that fit back inside. A model that is too big or too tall cannot be moved inside: scale it down or pick a larger printer. Close the warning to hide it until the next move.
- **Align** and **Space evenly** are under **Arrange** too.
- **Pattern**, under **Edit**, makes a row or a circle of copies.
- A project can have several **plates**, each with its own models and settings. **Slice all plates** slices them one after the other.

**Object settings** and **Height ranges** are under **Edit** when one model is selected. **Object settings** give one model its own walls, layers and infill. **Height ranges** change them between two heights; the layer height of a range applies to the whole plate.

**Part types** are in **Object settings**. A **Negative** part is cut out of the model it overlaps. A **Modifier** part prints its overlap with its own settings. A **Blocker** stops support where it sits.

## Change a model

These are under **Edit**. A change that rebuilds the shape can remove paint; the message says so.

- **Repair mesh** runs the same repair as the **Repair mesh** button in the **Checks** panel: it closes holes, fixes face directions, removes bad triangles and cleans self-intersections. It opens a panel below the Shape tiles that shows the mesh checks (closed surface, face directions, bad triangles, self-intersections and separate pieces), the repair status and the fixes that were applied. The **Repair mesh** button in the panel runs the repair again. **Weld cracks** joins points closer than the weld distance, then repairs. **Rebuild surface** builds a new closed surface from a grid for badly damaged meshes; details smaller than the grid are lost and the result says which size. With more than one visible model, **Repair all** fixes every broken model on the plate and keeps the clean ones.
- **Split parts**, **Smooth**, **Simplify** and **Mirror** work with one click.
- **Hollow** keeps a wall and can add 1 to 6 drain holes. **Round** and **Chamfer** work on all sharp outer edges.
- **Combine** joins, cuts or intersects with a shape or a second model.
- **Plane cut** cuts at any angle, and can add pins, tabs, plugs, dowels, snaps or dovetails.
- **Fit to bed** cuts a large model into parts that fit (up to 64), with joints. **Auto split** also turns the model and lays out the parts.
- **Face & edge** pulls or replaces a flat face, cuts a hole, and rounds or bevels chosen edges. Each step stays in the **Features** list, where you can change or remove it.
- **Sketch & extrude** draws a simple outline on the bed.
- **Sculpt** has twelve brushes, a mask, symmetry and detail layers. It rebuilds the model from small cells (at most 1,500,000), so fine detail depends on **Voxel size**.
- **Measure** gives the distance between two points.

**Paint** has a brush radius; 0 paints a whole flat face.

- **Color** gives each color its own filament. You need several nozzles or a filament changer.
- **Enforce** and **Block** add or stop support. **Overhang support** paints all overhangs for you.
- **Seam** pulls the start of each layer to the painted side. **Fuzzy skin** makes the wall rough there.

## Draw CAD parts

**CAD › Sketch** makes parts with true curves and a history you can edit.

1. Click **New part from a sketch** and draw lines, rectangles, circles, arcs and curves.
2. Type sizes, and add rules such as **Level**, **Parallel**, **Equal** and **Tangent**. The status line says when the sketch is fully defined.
3. Click **Finish** to extrude, revolve, sweep or loft it.
4. Click **Pick a face or edges**, then the part, to add a sketch, a hole (M3 to M6), rounded or beveled edges, or a hollow.
5. Click the round side of a rod or a hole to cut a **screw thread** into it. M4 to M10 set the usual pitch and depth.
6. **Repeat a step** does a sketch, hole, thread or joined part again, in a row or around an axis.
7. **Join or cut with another part** adds a second CAD part where it stands on the plate, cuts it out, or keeps the overlap. The joined part keeps its own steps inside this one.

Change a size in an early step and the later steps follow. A change that cannot work leaves the part as it was and names the step. Mesh tools such as Sculpt do not add CAD steps; **Restore CAD shape** goes back.

Threads have not been tried in a real print. Leave about 0.4 mm of room between a rod and its nut, and print a short test first.

The CAD group also has ready-made threaded rods and nuts, joints between models, saved configurations, drawings with sizes, a simple beam check and lightened copies. The beam check is a rough estimate, not a proof of strength.

## Check before slicing

The **Checks** panel marks thin walls, overhangs, sharp edges, separate shells and mesh faults on the model, and offers fixes. For mesh faults, **Repair mesh** runs the same repair as **Repair mesh** under **Edit**. For thin walls it offers gap fill, a brim, and **Thicken walls**: every surface moves out by one line width, so walls get about two line widths thicker, holes get smaller and edges get round. You can undo it. Two color maps show overhangs and wall thickness. **Show layers** cuts the models at a layer height so you can drag through them layer by layer; warning dots above the height are hidden. They are guides, not measurements. Some checks are skipped above 30,000 triangles. When a slice stops on a problem the app can fix, the message at the bottom has a button that fixes the problem and slices again: **Move onto bed and slice** for a model that is outside the bed but fits it, **Arrange and slice** for overlapping models, and **Thicken and slice** for walls thinner than the line width. Slice goes ahead when the geometry engine accepts the solid; mesh faults that remain appear as warnings in Preview. **Repair mesh** checks its result and retries with a new surface if the mesh still fails the check. Use **Repair mesh** under **Edit** or **Checks** to clean a mesh before slicing. This also works for **Slice all plates** when one plate stops on a fixable problem.

Open it with **Checks** in the top bar. It has two more tabs, **Compare** and **Fix this print**.

**Compare** slices the plate with two sets of settings, with the slicer you picked, and shows time, material and other numbers side by side. It can also compare two G-code files.

## Slice

A progress bar shows how far the slice has got: on the busy card, and at the bottom status bar with the current layer and a percent. An external slicer shows the stage without a percent. **Cancel** stops a slice that takes too long; Escape does the same. When you slice all plates, the finished ones stay. A resin plate cannot be canceled.

**OrcaSlicer** is the default. Pick your printer from its own list of about 1,200, then its quality and filament. The settings you change afterwards replace the values of that profile. The profiles are downloaded once.

**PrusaSlicer** is the second choice. It does not get modifier and negative parts, height ranges, seam paint or fuzzy skin; a note tells you.

**The built-in engine** is for quick looks and simple prints. **Quick preview** uses it once without changing your choice.

You can download both programs under **Printer and engine…**, or use your own copy. MeshSlice Studio downloads OrcaSlicer 2.5.4, and PrusaSlicer 2.9.8 on Windows and macOS. On Linux it downloads PrusaSlicer 2.8.1, because later versions have no Linux AppImage.

**Show all OrcaSlicer settings** adds every other setting of OrcaSlicer, with its own names. A setting that would run a program is left out.

Settings worth knowing:

- **Presets:** printers sorted by brand, materials, and your own presets. Type in **Find printer…** to search.
- **Import profile…** reads PrusaSlicer `.ini`, OrcaSlicer `.json` and MeshSlice settings files.
- **Adaptive layers** prints slopes with thinner layers. **Variable layer height** does it between heights you choose.
- **Infill:** Grid suits most parts, Gyroid is even in all directions, Concentric suits soft parts, and Lightning only saves filament.
- **Support styles:** Grid, Normal, Snug, Organic, Tree and Hybrid. **Build plate only** keeps support off the model.
- **Max flow** slows lines that need more plastic than the hotend can melt.
- **Pause at Z** stops once at a height, for example to put in a nut.
- **Print model colors** gives each model color its own filament.

**Start and end G-code** are templates for Marlin, Klipper or RepRap. **Bed mesh** adds a saved mesh or a new probe; leave it off when your printer has no probe, or when its preset already probes. You can use values such as `{nozzle_temp}`, `{bed_temp}`, `{layer_height}` and `{bed_z}`, and simple PrusaSlicer expressions such as `{if ...}`. An older project keeps its old start code until you click **Update start template**.

**Resin printers** get a generic ZIP with one picture for each layer. It is not a job file for a specific printer brand.

## Preview

Move through the layers with the slider, or type a layer number. Click a line type in the list to hide or show it. White dots show seams, and a green dot shows where the layer starts.

**Simulate print** plays the print. It starts at 10× speed. Pick another speed from 1× to 600× in the **Speed** list. **File › Open G-code…** shows a file from any slicer.

**File › Export** writes G-code, also of all plates at once, STL, OBJ, 3MF and STEP. CAD parts keep true curves in STEP; other models get flat faces.

## Print

Click **Print…** and add a printer. The window has four sections: **Print**, **Controls**, **Spools** and **History**.

| Printer | You need | Notes |
| --- | --- | --- |
| OctoPrint | Address, API key | Does not report the layer number |
| Klipper (Moonraker) | Address, sometimes an API key | Fastest status updates |
| PrusaLink | Address, API key | Status, upload, pause, resume and stop only. Some printers refuse G-code without their own start code |
| Bambu Lab (experimental) | IP address, LAN access code, serial number, model | See below |

Keys are kept in the keychain of your system, not in the project.

**Watching a print.** The status updates every 4 seconds, also when the Print window is closed. To keep watching without the window, close it and choose **Send to taskbar** (on a Mac, **Keep in menu bar**). **Close** stops watching. You get a notice when a print ends, stops, stalls for 5 minutes, cools down by accident or loses its connection.

**Controls.** You can set temperatures, fan and speed, move, home, calibrate, restart the firmware and use **Emergency stop**. Emergency stop acts at once, without a question. Moves and calibration are locked during a print. PrusaLink and Bambu Lab do not take these commands.

**Camera.** Enter a snapshot address and, for live video, an MJPEG stream address. RTSP, WebRTC and HLS do not work. A live picture that freezes later is not noticed.

**Failed print check.** Turn on **Watch the camera and pause a print that looks failed** and download the detection model (202 MB). Every 10 seconds a picture is checked on your computer; no picture leaves it. Three suspicious pictures in a row pause the print. In a test with 100 photos it found 24 of 32 failures and flagged 3 of 68 good prints. It misses failures, so do not rely on it for safety.

**Bambu Lab.** Slice with the Bambu Lab profile in OrcaSlicer. **Bambu Connect** opens the file in Bambu's own app, where you start it. **Developer Mode** lets MeshSlice Studio start it, but turns off the Bambu cloud on the printer. Prints with several filaments go through Bambu Connect.

The first time MeshSlice Studio connects to a Bambu Lab printer, it saves a fingerprint of the printer's certificate, its digital ID. On each later connection it checks that the certificate is the same. If it changed, the app stops before it sends your access code or a file. Check that the printer is the one on your network. Remove the printer and add it again only if you trust the change.

**Filament spools.** Keep a list of spools with the grams left and link one to a printer. Each print started here is taken off when it ends. A stopped print counts by its progress, which is an estimate. A print that ends while the app is closed is taken off at the next start, if the printer can still tell how it ended. A Spoolman spool can be used instead.

**Obico** (optional) can watch your prints through your own Obico account.

**Fix this print** keeps the settings and a camera picture of a failed print, suggests one or two changes, and slices again with them.

Say what the picture shows, or download the image model once (89 MB) and click **Read the picture**. The picture stays on your computer. The app knows two problems: loose filament (spaghetti), and gaps or thin lines from too little filament. In pictures of failed prints that it had not seen before, it named the right one of the two in about 9 of 10. All of those pictures came from the camera of one printer, so it can be wrong more often on yours. Change the answer if you see something else.

## Print farm and queue

**Farm…** has a section for the printers, the queue, the saved G-code files, the spools, the history, statistics and the phone.

- **A job starts by itself only when** you turned that on, the printer is idle, its model matches the file, its spool has enough filament, and you clicked **Bed is clear**. Each click allows one job. The queue shows why a job waits.
- **Start now** sends one job, and first asks if the bed is clear.
- **Automatic bed clearing** is only for printers with hardware that takes the print off. MeshSlice Studio cannot see if the bed is really empty.
- **The library** keeps up to 200 sent files, so you can send one again or use **Retry** in the history. Both first ask if the bed is clear. **Clear** and **Clear queue** ask too, because the list cannot be brought back. Retry uses the printer that ran the job. The history keeps 200 jobs.

**Phone view** is a small web page with progress, camera, pause, resume and stop. Turn it on, then scan the code with your phone. It works through [Tailscale](https://tailscale.com), a private network for your own devices: install it on this computer and the phone, sign in on both, and pick the address marked **Tailscale**. Tailscale encrypts the connection and works at home and away. The app must be running. **Make a new link** blocks the old one.

**On your home network,** click **Allow unencrypted link on this network** to get a second address for phones on the same network. That connection is not encrypted, so anyone on that network with the link can pause and stop your prints. Click **Use Tailscale only** to turn this off again.

**Phone alerts** tell you when a print ends, fails or stops, or when maintenance is due. They are off until you turn them on. They go through [ntfy](https://ntfy.sh), a free app, so they leave your network. The alert has no printer or file name unless you allow it. Anyone who knows your topic can read the alerts.

**Maintenance,** under each printer, counts print hours and reminds you to clean, grease or replace parts. Set the hours from the manual of your printer.

## Save, open and recover

- **Save project…** keeps all plates, models, paint, CAD steps and settings in one `.meshslice` file.
- A project never changes the slicer program of your computer.
- Unsaved work is copied every few seconds. After a crash, the next start offers **Recover work**. A copy that cannot be opened is kept, and a message says where.
- The queue and the history also survive a crash. A job that was being sent comes back with a note to check the printer first.
- A failed save, for example on a full disk, leaves the earlier file as it was.

## Updates

MeshSlice Studio looks for a new version when it starts; you can turn that off in **Help › Check for Updates…**. The update prompt and the Updates window show the release notes as clean text with bold section names and bullet items; long notes scroll in a small box. **Install update** downloads the file, checks it, closes the app, installs and starts the new version. It asks first when you have unsaved work. Each update must carry the signature of the maker of MeshSlice Studio, so an update that someone else put on the download page is refused. This check starts with 0.8.5; older copies still update without it. The Mac app 0.6.0 cannot update itself: install a newer version once by hand. On a Mac, keep the app in Applications.

## Known limits

- **Not tested on real hardware.** Printers, cameras, Obico and Spoolman were simulated. Before a stable release, each printer type is checked with real hardware; see the [hardware validation checklist](hardware-validation.md).
- **No vendor clouds.** Elegoo Link and Prusa Connect do not work. MakerBot and UltiMaker need their own software.
- **Not supported:** belt printers, printers with two independent heads (IDEX, IQEX), 3D mice, and plugins.
- **Built-in engine:** Arachne walls, Gyroid and Cubic infill, and tree supports are simplified. **One object at a time** does not check that the print head has room.
- **Resin:** no support tips, no vendor file formats, at most 4096 pixels on each side.
- **English only.**

## When something goes wrong

- **The 3D view is slow.** Without a usable graphics card, it is drawn by the processor. The rest of the app works as usual.
- **Slicing stops with a message about the plate.** A model is outside the bed, or two overlap. Click the fix button in the message, or use **Auto-arrange**. A model that is too big or too tall must be scaled down or given a larger printer.
- **Slicing stops with a message about a mesh.** Select the named model and click **Edit ▸ Shape ▸ Repair mesh**, or click **Repair mesh** in the **Checks** panel. If that fails, try **Weld cracks** or **Rebuild surface** in the Repair mesh panel.
- **OrcaSlicer or PrusaSlicer fails.** The message shows its own error text. Check the picked printer and the program path under **Printer and engine…**.
- **A job is refused for a printer.** It was sliced for another model. Pick the right printer and slice again.
- **The secure connection to a Bambu Lab printer changed.** MeshSlice Studio stops before it sends your access code or a file. Check that the printer is yours on your network. Remove the printer and add it again only if you trust the change.
- **The printer address sends MeshSlice Studio on to another address.** Enter the address from the message in the printer settings, for example with `https://`.
- **The plate changed while it was sliced.** The finished file no longer fits the plate, so it is dropped. Slice again.
- **A command was sent, but the printer did not confirm it.** The printer can still be working on it, for example while it heats. Look at the printer before you send it again. After an Emergency stop without an answer, use the switch on the printer.
- **Something else went wrong.** **Help > Show Problem Log** opens the folder with the log of errors. It has no printer keys in it, so you can send it along with a report.
- **The saved keys cannot be read.** The keychain of your system is locked. The keys stay saved: unlock the keychain and start the app again. If the message comes back, save the printer again with the key field empty to remove the old saved key. This works when your printer needs no key, as on many Klipper (Moonraker) setups.
- **A key cannot be saved.** Unlock the keychain of your system and click **Save** again. On Linux a real keyring is needed.
- **OctoPrint takes the file but does not print.** The printer is busy or not connected to OctoPrint.
