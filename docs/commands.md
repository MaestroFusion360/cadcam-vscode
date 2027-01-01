# CAD/CAM Tools reference

[Overview](../README.md) · [Editors](#drawing-editor) · [CAD](#cad-and-3d--requires-minicad-cli) · [CAM](#cam--requires-minicad-cli) · [G-code](#g-code--requires-egp) · [Settings](#settings) · [Chat](#chat)

## Frequently asked questions

- **Is it free?** Yes. CAD/CAM Tools, MiniCAD and EGP are free. The extension is licensed under GPL-3.0-only. See the linked application repositories for their respective license terms.
- **What works immediately after installation?** DXF, DWG, STEP/STP, STL, PDF and saved MiniCAD CNC project previews, plus local drawing creation, editing, **Save DXF** and vector PDF-to-DXF export. No external application is required.
- **Can I measure drawings and 3D models?** Drawing entity properties and 3D model inspection are available. Dedicated interactive distance, diameter and angle measurement in standalone viewers is not documented.
- **Can I convert files?** Vector PDF to DXF works directly in the extension. Use **Save DXF** in the drawing editor for a local copy. The scene editor offers local **Export STEP**. **Export 3D Model** writes STEP or STL. **Apply** requires MiniCAD CLI. DWG viewing uses LibreDWG internally; a standalone DWG-to-DXF export command is not documented.
- **Why does NC preview require EGP?** EGP interprets the NC program and supplies the execution trace; the extension displays it. EGP desktop is needed for machining simulation, not for NC preview.
- **Do I need Copilot?** No for viewers, editors, commands or the standalone CLI. VS Code Chat integration requires an agent supporting VS Code language model tools. External agents can use the standalone CLI with shell access or connect to the [local MCP server](../README.md#connect-an-mcp-client).
- **Can I share results with someone who does not use the extension?** Yes. DXF, STEP, STL, SVG and NC files can be shared with compatible applications. MiniCAD CNC archives and JSON recipes require compatible tooling to edit or regenerate their contents.
- **Does everything run locally?** Viewers and engineering operations run locally and offline. AI services may have separate connectivity and subscription requirements.

## Quick start

**Try the offline viewers.** Download [plate.dxf](../examples/plate.dxf) and [plate.cnc](../examples/plate.cnc) into a trusted folder. Open the DXF and hide the NOTES layer to remove the centre lines. Open the CNC project beside it to inspect the four saved operations. For MiniCAD processing, keep [plate.cam.json](../examples/plate.cam.json) beside the DXF. See [the example walkthrough](../examples/README.md).

For standalone viewing, simply install the extension and open a supported file from the Explorer. To run CAD/CAM or G-code commands, follow these steps:

1. Open a trusted workspace in VS Code.
2. Install the applications you need. MiniCAD handles drawings, 3D models and CAM. Easy G-Code Plot (EGP) handles NC analysis, export and simulation.
3. Open **Extensions** (`Ctrl+Shift+X`), find **CAD/CAM Tools**, then choose **⚙ → Extension Settings**. Select **User** to reuse the paths across projects or **Workspace** for this project only.
4. Paste the full path, including the executable name, into each relevant field. The table shows the Windows file names. Leave out surrounding quotes even if the path contains spaces.

    | Application | CLI Path                  | GUI Path              |
    | ----------- | ------------------------- | --------------------- |
    | MiniCAD     | `minicad_cli.exe`         | `MiniCAD.exe`         |
    | EGP         | `easy_gcode_plot_cli.exe` | `easy_gcode_plot.exe` |

5. Open **CAD/CAM → Commands** in the Activity Bar or search for `CAD/CAM:` in the Command Palette. Select an operation and follow the prompts.

**After a settings reset**, check both scopes. A workspace value can override your user setting. Windows setup installations of MiniCAD are detected automatically. Both CLI programs can also be found on `PATH`. For EGP simulation, set **EGP → GUI Path**. To browse for a file, run **CAD/CAM: Configure MiniCAD and EGP**.

**In the Russian interface**, open **Extensions → CAD/CAM Tools → ⚙ → Extension Settings**. Set **Cli Path** and **Gui Path** to the full paths from the table. Use **CAD/CAM: Configure MiniCAD and EGP** to browse for a file.

File-based commands are also available from the Explorer context menu. A selected file is assigned to the first compatible, unsupplied input field in the preset declaration order; later inputs are prompted separately. Save changes to input files before running a command.

VS Code uses its display language for command names, setting descriptions, dialogs and built-in presets. English and Russian are available. Setting keys, CLI flags and recipe identifiers stay the same in both languages.

## Features and application requirements

| Feature                                                                                                  | External application required                                          |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| View DXF drawings                                                                                        | None — built-in MLightCAD viewer                                       |
| View DWG drawings                                                                                        | None — built-in MLightCAD viewer with the LibreDWG converter (GPL-3.0) |
| View STEP and STP models                                                                                 | None — built-in OCCT WASM viewer                                       |
| View binary and ASCII STL models                                                                         | None — built-in Three.js viewer                                        |
| View PDF documents                                                                                       | None — built-in PDF.js viewer                                          |
| View saved MiniCAD `.cnc` projects                                                                       | None — reads saved toolpaths or the embedded DXF                       |
| Create and edit drawings, inspect entities and use **Save DXF**                                          | None                                                                   |
| Edit 3D scenes, measure B-Rep elements and export visible bodies to STEP | None — built-in OCCT WASM |
| Apply drawings or scenes with **Apply**, run CAD recipes, generate toolpaths and postprocess | MiniCAD CLI                                                            |
| G-code analysis, NC toolpath previews and NC/DXF exports                                                 | EGP CLI                                                                |
| Open a CNC project in MiniCAD                                                                            | MiniCAD desktop application                                            |
| Launch machining simulations or open an NC program in EGP                                                | EGP desktop application; EGP CLI where required by the operation       |
| Combined MiniCAD-to-EGP workflows                                                                        | Both MiniCAD and EGP                                                   |

[MiniCAD](https://github.com/MaestroFusion360/minicad-site) and [Easy G-Code Plot (EGP)](https://github.com/MaestroFusion360/easy_gcode_plot) are optional installations. Install only the application needed for the engineering operations you intend to use. Commands that invoke MiniCAD or EGP cannot run without the corresponding executable. Geometry calculations, toolpath generation and G-code analysis are performed by those applications, not by the extension itself. All these operations work offline.

## Built-in viewers — no MiniCAD or EGP required

In the Explorer, open DXF, DWG, STEP, STP, STL or PDF files directly in the built-in viewers. No external CAD/CAM application is needed. Split or move the tab to view documentation beside drawings and models.

- DXF and DWG drawings open directly in MLightCAD. DXF supports ASCII and binary files. Use **Layers** to hide or show geometry, drag to pan, scroll to zoom at the cursor, and double-click to fit the visible drawing. DWG support uses the GPL-3.0-licensed LibreDWG converter.
- STEP, STP and STL models open with orbit, pan and zoom. **Wireframe** shows boundary and crease edges. STEP and STP use OCCT WASM and retain the body and face colors returned by OCCT. Binary and ASCII STL use the Three.js loader. Click a face, edge or corner of the view cube to select its direction, or drag the cube to orbit the model.
  ![Vector PDF with selectable text and DXF export](../resources/assets/pdf.png)

- In PDF previews, **Ctrl+wheel** (or **Command+wheel** on macOS) zooms around the pointer. The wheel alone scrolls through the document.
- PDF documentation opens locally in PDF.js with scrolling, selectable text, page navigation and zoom.
- **Export TXT** (at the end of the left toolbar group, before zoom) extracts the PDF text layer into a `.txt` file. Scanned PDFs without a text layer report that no extractable text was found.
- **DXF** exports the current PDF page with separate layers for geometry, text, dimensions and symbols. The save flow asks for the drawing scale. Repeated PDF arrowhead outlines are collapsed into single MiniCAD-compatible `SOLID` triangles on `PDF_SYMBOLS`; dimension lines and extension lines go to `PDF_DIMENSIONS`.
- In VS Code Chat, use **#cadcamInspectPdf** to read a workspace PDF drawing page. It returns embedded text, positioned labels, paper dimensions, samples of recovered circles and arcs, and candidate dimensions with their printed labels. Omit the file to inspect the active PDF and use `page` to navigate. This runs locally. Paper measurements need scale calibration before use as part dimensions. Raster scans require separate OCR.
- Use **#cadcamConvertPdfToDxf** with a new `output` path and confirmed `scale` to convert a vector PDF page to editable DXF without opening a viewer. The tool passes the result to MiniCAD Inspect Drawing by default. Set `inspectInMiniCAD: false` for DXF-only output. The DXF separates `PDF_GEOMETRY`, `PDF_TEXT`, `PDF_DIMENSIONS` and `PDF_SYMBOLS`. Horizontal and vertical dash-dot strokes go to PDF_CENTERLINES. The 185 x 55 mm ESKD title block helps identify PDF_FRAME and PDF_TITLE_BLOCK. Other CAD applications need these fonts in their font search path for editable GOST text. Enable `cadcam.pdf.gostStrokes` to export the lettering as polylines for viewing without installed fonts. Vector annotations that cannot be identified remain on the geometry layer. Filled regions become outlines, raster images are skipped, and PDF clipping can leave extra linework. Review the DXF and select the intended contours before CAM.
- **Drawing fonts.** The extension includes [LibreCAD OpenGost AR and BR](https://github.com/LibreCAD/LibreCAD/tree/master/librecad/support/fonts) under SIL OFL 1.1. By default (`cadcam.fontsPath` empty) it uses the `resources/fonts` folder inside its own installation — for example `%USERPROFILE%\.vscode\extensions\maestrofusion360.cadcam-vscode-*\resources\fonts` on Windows or `~/.vscode/extensions/maestrofusion360.cadcam-vscode-*/resources/fonts` on macOS and Linux — and ships with those OpenGost fonts, so no extra files are needed. Set `cadcam.fontsPath` to use a custom folder; the value can be absolute or relative to the workspace folder and supports `${workspaceFolder}`. Custom files take precedence and the bundled OpenGost fonts remain as a fallback. This setting applies to the drawing viewer, **Edit Drawing Geometry** and PDF DXF export. To use the original KOMPAS fonts, place `GOST_AU.shx` and `GOST_BU.shx` from KOMPAS-3D's `Sys` directory in the custom folder; additional LibreCAD `.lff` files work there too. Reopen the editor after changing the setting or adding files. If the custom folder is missing, the bundled fonts are used.

![DXF layers](../resources/assets/dxf-detail.png)

In [fusion_sample.step](../examples/fusion_sample.step), open **Section**, select **Y** and enter **−22 mm** to see the [pocket and island](../resources/assets/step.png). Set **Y** to **51 mm**, reverse the cut with **⇄** and rotate toward the back to inspect both counterbores.

![STEP section through both counterbored mounting holes](../resources/assets/step-detail.png)

## CNC project and NC program previews

Open CNC, NC, MPF, SPF, PTP, TAP or GCODE files from the Explorer. For `.h` and `.iso` programs, select **Open With → CAD/CAM** to keep their usual editor associations.

MiniCAD `.cnc` project archives open offline in the built-in viewer without installing MiniCAD or EGP. The viewer reads saved toolpaths from `cam.json` and displays `drawing.dxf` if the archive has no usable trajectories. Generating new toolpaths and postprocessing require MiniCAD CLI. The **Open in MiniCAD** button launches the MiniCAD desktop application; it is disabled with a setup hint until the executable is found.

The `.cnc` extension is reserved for MiniCAD project archives. Use `.nc` or another supported NC-program extension for plain-text G-code. NC preview requires EGP CLI (`easy_gcode_plot_cli trace`).

- CNC and NC toolpaths open in **XY**. CNC uses the plane selector next to zoom. NC uses the view cube. The slider below either view scrubs through movements in execution order.
- **Rapid moves (G0)** toggles rapid moves. **Dashed rapid moves** switches their line style. Selecting a source line or clicking a toolpath segment moves the trace slider to the end of that source line. **Open in EGP** requires the EGP desktop application and opens the program with the selected machining mode. Choose **Auto**, **Milling** or **Turning** to set that mode. Auto delegates to EGP. For ambiguous FANUC files, select Milling explicitly if needed. For simulation, pass the MiniCAD v2 manifest with `--bundle`. The optional `millingCylinder` array contains center X, center Y, diameter, Zmin and Zmax in mm along WCS Z and requires an updated EGP build. The resolved trace metadata determines the displayed machining plane. The button is disabled with a setup hint until EGP is found or the mode is known. EGP identifies the source controller and the toolbar displays it next to **Auto**. If EGP returns a partial trajectory, the preview shows the resolved movements with a status message. Programs with no displayable movements fall back to their read-only source with **Retry** and **Open Source**. Diagnostics, native command output and exit status appear in the CAD/CAM Output channel.

Select **Tool** in NC preview to show the matching tool from the MiniCAD Tool Library. Drag the slider to move the tool along the path. If the match is ambiguous, choose the tool in the drop-down list.

![FANUC pocket toolpath with the 8 mm end mill T2 selected automatically](../resources/assets/cadcam-vscode.png)

**Export SVG** writes the displayed DXF or MiniCAD CNC drawing as vectors. Other CAD/CAM exports capture the visible view at up to three times its displayed size. 3D models and NC trajectories retain the current orientation and zoom in both export formats.

## CAD/CAM sidebar

Select the cube in the Activity Bar to open CAD/CAM. **Commands** groups ready-made operations and the bundled MiniCAD/EGP native command catalog under **CAD and 3D**, **CAM** and **G-code**. CAM includes project operations in addition to the four guided operations; the tool library is opened by the single **Tool Library** command. Commands with an existing guided operation appear once and use its editor or prompts. Clear **Filter by active file** to see commands for other formats. Clear the search to restore previously expanded groups. Use the filter above the commands to search by title, description or command ID. Native entries have short action names; their tooltips show the full description and command ID. The gear opens the extension settings.

**Diagnostics** show elapsed time for launched commands and up to 12 recent steps. Use **Copy diagnostics** from the history context menu. Review copied text before sharing it, as errors can contain paths or project data. The history stores a limited stderr excerpt on failure. Scene Editor, Tool Library, CAM and NC Trace show progress after three seconds and offer details on failure. Browser previews use the same notices for supported operations. Browser CAM editing and exports are unavailable.

**Run History** keeps the latest 30 runs from the sidebar, Command Palette, Explorer and Chat in the current workspace after VS Code restarts. Expand a run to open its output folder or up to 30 listed results, or read its error. **Clear Run History** in the view title removes the recorded runs and keeps the generated files on disk. Preparation errors are also recorded. Use **Repeat Run** on an entry with saved arguments to run it again with the current application settings and preset definition. For presets, the inputs and parameters are retained, and declared output destinations are requested again. Repeat Run is unavailable when the serialized replay data, including any generated recipe, exceeds 512 KiB. The run record and its results remain available. Confirm the planned run before execution.

In **Custom Scenarios**, choose **Add Scenario**, enter a name, and fill in the JSON in the normal VS Code editor. Each editor contains one preset object (not the enclosing `version`/`presets` object). Keep the generated `id` unchanged. The new scenario is stored in the workspace's `.cadcam/scenarios.sqlite3` database and appears in the list immediately, even with an empty `steps` array. Use **Save** (Ctrl+S) to validate and store edits. Add at least one step before running the scenario. Use the view title actions to add, refresh or clear scenarios, and the inline actions to edit or delete individual scenarios. Empty scenarios are marked as drafts and open in the editor when clicked. Clicking a ready scenario saves any unsaved edits before running it; a failed save prevents execution. In a multi-root workspace, each folder has its own database. Existing presets from the configured `cadcam.presetsPath` are imported once per path when the database is opened. After import, SQLite is the source of truth; later JSON edits are not synchronized, and existing scenario IDs are not overwritten. Use the scenario editor to update imported definitions.

## Commands

All commands use the `CAD/CAM:` prefix. Numeric recipe prompts use a decimal point without thousands separators; spaces separate coordinates. The standalone CLI requires Node.js 22.13 or later.

Guided operations use a compatible file from the active editor or preview as the default input. The sidebar filters file-specific guided MiniCAD operations by format and shows commands for the active file's application. Use the Command Palette to pick another input file for a guided operation. Guided EGP operations take the active NC program, while batch analysis and batch export ask for a folder. Additional commands ask for their input files explicitly; they do not fill in the active file automatically.

### Drawing editor

![Drawing Editor with a selected circle](../resources/assets/drawing-editor.png)

The drawing and 3D editors keep a temporary draft. During editing, they record document changes at most once per second and track camera changes separately. They save undo history when the panel is hidden or unloaded. Use **Save** to keep a file you can reopen after closing the panel.

**Create Drawing**, **Edit Drawing Geometry**, and **Inspect Drawing** use the internal MiniCAD editor. The editor opens text and binary DXF, DWG and the drawing embedded in a CNC project. Create and edit calculate geometry locally. **Save DXF** opens a VS Code save dialog and writes the drawing with the local DXF writer without starting MiniCAD; it is a separate artifact and does not replace native **Apply** or mark the editable JSON draft as saved. **Apply** writes a new DXF or CNC file through MiniCAD CLI. Source blocks and dimensions are retained as native entities. The original drawing and its CAM setup stay in the source file. **Inspect Drawing** opens the same canvas with entity properties and can save the local inspection report as JSON.

The **Snap** toolbar under **Annotations** controls drawing snaps, including optional quadrants, tangents and perpendicular feet. **F9** toggles grid snap. In the right **Properties** panel, **Ortho**, **Polar tracking** and **Polar angle step** sit above **Grid** and constrain pointer directions; object snaps take precedence. To insert text, choose **Text**, pick two opposite corners and enter the contents in the text editor. Linear dimensions use a 5 mm text height and 1.25 mm filled arrows by default and are saved as DXF dimensions.

The 2D editor uses the MiniCAD **Dimension** command (`D`) with a common type selector, coordinate input, live placement and dimension options. Select a straight edge, two points, a circle or an arc to set the source; change the dimension type without losing a valid radial source. The hatch dialog supports solid colour fill, MiniCAD material patterns and editable wood rings.

Select geometry and use **Create macro element** in the canvas context menu to group it into a MiniCAD-compatible DXF macro. Double-click a macro to edit its members, press `Esc` to finish, or use **Destroy macro element** to restore its geometry. **Raise** (`PgUp`) and **Lower** (`PgDown`) change the order of the selected objects, including solid fills. **Copy properties** and **Paste properties** transfer graphic properties between drawing editor panels. Undo/redo tracks these document changes.

Use **Extend** to pick a line or arc near the end to extend, then its boundary. Hold **Shift** and drag a rectangular frame to stretch: geometry fully inside the frame moves as a whole, while only the vertices inside the frame move for lines, polylines and splines that cross it. Move the frame and click to apply; **Esc** cancels. Both preserve entity IDs and support undo.

To insert a **Leader**, pick the arrow tip, elbow and shelf end, then enter its label. Select a linear dimension and use **Edit tolerance** in Properties to set deviations, limits or a symmetric tolerance. **Mirror** keeps the original by default. Rectangular and circular arrays show their copies while you adjust the parameters. **Finish** inserts the copies.

### 3D recipe editor

Load [bearing-housing.json](../examples/bearing-housing.json) in **Build 3D Model**. Select **Front bearing** to inspect the cutting cylinder. Its radius is 23.5 mm and its axis runs along Y. The cutter starts 2 mm in front of the flange, so its 16 mm length produces a 14 mm seat.

![Front bearing cutter and native housing preview](../resources/assets/scene-bearing-seat.png)

Select **Housing** to see how the editor subtracts **Front bearing** from **Rear seat**.

![Final Boolean cut in the Scene Editor](../resources/assets/scene-editor.png)

Use **Build 3D Model** to define bodies from primitives, STEP/STL imports or Boolean results. Enable **Preserve STEP assembly** for a STEP assembly. Switch the scene list to **Actions** to edit the execution order and set body visibility, holes, fillets, chamfers, arrays and other native actions. Use **Inspect input topology** to look up one-based face, edge and vertex IDs at the selected step.

To inspect a body, select it, open **Section**, choose the axis and offset, then click **Apply**. Applying again replaces the cut for that body. Use **Clear display section** to restore the full view. These preview changes leave the construction tree, saved recipe and Undo history unchanged.

OCCT WASM evaluates the scene, measures exact B-Rep elements and builds the visible meshes in a worker. **Export STEP** saves visible bodies, including their placements. A display section leaves the exported solid intact. Use **Apply** for MiniCAD processing. Drag either border of the scene and parameters panels to resize them; double-click a border to reset its default width, or focus it and use the arrow keys. See [process lifecycle and preview benchmarks](scene-worker.md).

The 3D toolbar opens scene recipes and STEP/STL models, saves scene recipes, and supports multi-selection, copy and paste. Use **Alt+↑** or **Alt+↓** to move the selected body or action in its list.

Select a solid and choose **Union**, **Subtract**, or **Intersect** from the 3D toolbar. In Parameters choose the tool body and click **Apply Boolean**. OCCT calculates the result, updates the base body and records the operation in **Actions**. **Inspect 3D Model** opens the same viewport and shows read-only properties for the selected body.

Use **JSON → Open recipe…** to reopen a version-1 scene recipe. **Save JSON** retains action order, identifiers and nested parameters. When you save a scene to a different directory, relative STEP/STL paths are adjusted to refer to the same files. **Apply** submits the scene recipe to MiniCAD.

### CAM and saved recipes

Use **Generate CAM Toolpaths** from a drawing or CNC project. Reuse its saved Setup and tools when available, or enter stock, tooling and machining parameters. Choose the geometry for each operation. MiniCAD validates the selection and calculates the toolpath.

**Use an existing recipe file** is available for CAD, CAM and 3D scenes. Custom scenarios and agent calls accept file paths through `inputs.recipe` and `inputs.scene`. **Repeat Run** retains the recipe and lets you choose a new destination.

Native command IDs work with `cadcam_run_command` and `node out/cli.js run <id>`, and are represented in the sidebar by guided operations or additional commands. Additional native commands are also contributed to the Command Palette with localized titles; guided operations keep their existing single entry. Select **Generate CAM Toolpaths** to create trajectories with geometry selection, tools and machining parameters.

Additional commands collect their required arguments through file dialogs, choice lists and parameter fields. For example, **Export CAM to Excel** first asks for the source CNC/DXF project, then opens a save dialog for the XLSX workbook. Optional CLI flags use the native defaults. Cancelling a dialog stops the command. These sidebar commands do not require entering a JSON argument object.

From the Command Palette, use **Run MiniCAD Command** or **Run EGP Command** with a JSON array of CLI argument strings, for example `["cam", "library", "list", "--kind", "milling", "--json"]`. Guided operations in the tables below retain their individual prompts and editors.

### CAD and 3D

OCCT WASM handles scene evaluation, inspection and model export. The table shows the corresponding MiniCAD command IDs. Explicit `minicad.3d.apply`, **Apply**, drawing projection and CAM transfer use MiniCAD CLI.

| Command                              | Native ID            | Description                                                                                              |
| ------------------------------------ | -------------------- | -------------------------------------------------------------------------------------------------------- |
| Inspect Drawing                      | `minicad.inspect`    | View drawing geometry, layers and entity properties.                                                     |
| Create Drawing                       | `minicad.cad.apply`  | Draw geometry in the internal editor and save it as DXF or CNC.                                          |
| Edit Drawing Geometry                | `minicad.cad.apply`  | Edit geometry from a DXF drawing or CNC project and save it to a new file.                               |
| Dimension Plate Drawing              | `minicad.dimension`  | Add coordinate dimensions, a dimension table or both, with optional hole fit and thread tolerance class. |
| Render Drawing                       | `minicad.render`     | Export a drawing or selected sheet as SVG.                                                               |
| Build 3D Model                       | `minicad.3d.apply`   | Define primitives and imported bodies, then execute ordered 3D scene actions.                            |
| Inspect 3D Model                     | `minicad.3d.stats`   | Report properties of a STEP/STL file or bodies in a scene.                                               |
| Export 3D Model                      | `minicad.3d.apply`   | Export a model file, scene or selected body as STEP or STL.                                              |
| Insert 3D Reference into CNC Project | `minicad.3d.to-cam`  | Insert a reference mesh and, for an exact body, its projected outline.                                   |
| Extrude Closed Profiles              | `minicad.3d.extrude` | Extrude selected DXF/CNC profiles by a specified depth.                                                  |
| Revolve Closed Profiles              | `minicad.3d.revolve` | Revolve selected DXF/CNC profiles around a specified axis.                                               |

#### Additional CAD and 3D commands

| Command              | Native command ID       | Task                                                                                      |
| -------------------- | ----------------------- | ----------------------------------------------------------------------------------------- |
| Standard Fasteners   | `minicad.cad.fasteners` | Read dimensions of standard fasteners from the built-in catalogue.                        |
| Validate CAD Recipe  | `minicad.cad.validate`  | Validate a CAD recipe without writing an output file.                                     |
| 3D Topology          | `minicad.3d.topology`   | Get indexed vertices, edges or faces from a scene body.                                   |
| Select 3D Elements   | `minicad.3d.select`     | Resolve a JSON selection query against a 3D scene.                                        |
| Measure 3D Model     | `minicad.3d.measure`    | Measure a scene, its bodies or the distance between selected elements using a JSON query. |
| Batch CAD Processing | `minicad.batch`         | Run a JSON recipe pipeline for a folder of CAD files.                                     |

The extension starts `3d worker` internally when supported.

### CAM — requires MiniCAD CLI

| Command                         | Native ID                   | Description                                                               |
| ------------------------------- | --------------------------- | ------------------------------------------------------------------------- |
| Generate CAM Toolpaths          | `minicad.cam.generate`      | Select geometry, tools and machining parameters, then generate toolpaths. |
| Regenerate Toolpath             | `minicad.cam.regenerate`    | Recalculate saved machining operations.                                   |
| Analyze Remaining Milling Stock | `minicad.cam.stock-removal` | Generate a report of remaining stock from saved milling toolpaths.        |
| Postprocess                     | `minicad.cam.postprocess`   | Generate an NC program using the saved Setup or a selected postprocessor. |
| Run MiniCAD Command             | Custom arguments            | Run a MiniCAD command with custom arguments.                              |

#### Additional CAM commands and panel actions

Open a `.cnc` file to edit Setup, project tools, operation parameters and machining order in the [CAM panel](#cam-project-panel-minicad-0940). Operation parameters include numeric, boolean, text and known enum fields; applying them still uses the normal native Save or Recalculate path. The panel also supports Undo/Redo, selective recalculation, Excel export, stock calculation and saving the displayed remainder as STL. Use native commands for recipe validation and copying or deleting operations.

| Command                | Native command ID          | Task                                                                                                                           |
| ---------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Project CAM Data       | `minicad.cam.list`         | Read saved Setup, tools, operations and their states from a project. Use --summary to omit toolpath moves and source geometry. |
| Validate CAM Recipe    | `minicad.cam.validate`     | Validate a CAM recipe and generate it on a private copy without writing an output file.                                        |
| Edit CAM Operations    | `minicad.cam.edit`         | Apply CAM recipe changes to Setup, tools or operation parameters.                                                              |
| Copy CAM Operations    | `minicad.cam.copy`         | Copy selected machining operations and related geometry to another project.                                                    |
| Delete CAM Operations  | `minicad.cam.delete`       | Remove selected operations and their related CAM geometry from an exported copy.                                               |
| Reorder CAM Operations | `minicad.cam.reorder`      | Save a project with its machining operations reordered.                                                                        |
| Export CAM to Excel    | `minicad.cam.export-excel` | Export active-sheet CAM operation and tool tables to an XLSX workbook.                                                         |

#### MiniCAD tool library

![Tool Library showing a 10 mm ball end mill with two teeth and a maximum feed of 0.06 mm per tooth](../resources/assets/tool-library.png)

**CAD/CAM: Tool Library** opens the native tool library with searchable Milling and Turning groups, a live preview of the actual tool silhouette with the red trace-point marker and zoom controls, and geometry fields. Add, edit, duplicate and remove saved tools from the header. **Engineering Resources** retains the native catalog views. **Project tools** edits the tables in the open project. The library actions are available only inside **Tool Library**; they are not registered as separate commands. See [machining knowledge](machining-knowledge.md) for the shared database setting and agent workflow.

| Command                                       | Command ID             | Task                                                                                                  |
| --------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------- |
| Choose or copy materials and cutting database | `cadcam.chooseCatalog` | Open, export or switch back to the profile catalog.                                                   |
| Materials and cutting data                    | `cadcam.cuttingData`   | Manage material pairs, rates and operation priorities in [the SQLite editor](machining-knowledge.md). |
| Tool Library                                  | `cadcam.toolLibrary`   | Open the graphical tool library. Internal actions use `minicad.cam.library.*` CLI commands.           |
| Show MCP server                               | `cadcam.showMcpServer` | Show the MCP URL and workspace project of this window; offers **Copy URL**.                           |

### G-code — requires EGP

EGP CLI handles analysis, export and verification. Playback opens the EGP desktop application.

| Command                           | Native ID          | Description                                                                                                       |
| --------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Analyze active NC editor with EGP | `egp.analyze`      | Check the open program, including unsaved edits, and compare the results with the previous analysis.              |
| Analyze G-Code                    | `egp.analyze`      | Generate a JSON analysis report.                                                                                  |
| Export NC                         | `egp.export`       | Export an NC program in expanded or full mode.                                                                    |
| Export DXF                        | `egp.export`       | Export toolpath geometry as DXF.                                                                                  |
| Batch Analysis                    | `egp.batch`        | Analyze NC programs in a directory.                                                                               |
| Batch Export                      | `egp.batch-export` | Export NC programs or DXF toolpaths in a directory.                                                               |
| Simulate NC                       | `egp.simulate`     | Choose playback in EGP or verify execution, rapid tool contact with modeled stock and remaining material via CLI. |
| Run EGP Command                   | Custom arguments   | Run an EGP command with custom arguments.                                                                         |

#### Additional EGP commands

| Command          | Native command ID | Task                                                                      |
| ---------------- | ----------------- | ------------------------------------------------------------------------- |
| Parse NC Program | `egp.parse`       | Summarize program structure and syntax.                                   |
| Trace NC Program | `egp.trace`       | Calculate the motion trace used by NC Preview.                            |
| EGP Resources    | `egp.catalog`     | Manage tools, kinematics, templates, generators and simulation manifests. |

### Workflows and results

Presets require the applications used by their steps. Opening an existing result in a standalone viewer and configuring application paths do not require both applications.

| Command                       | Description                                                        |
| ----------------------------- | ------------------------------------------------------------------ |
| Getting Started               | Open offline examples and check the MiniCAD and EGP installations. |
| Open CAD/CAM Tools in Browser | Start the local web server and open CAD/CAM Tools in a browser.    |
| Engineering Resources         | Browse MiniCAD tool libraries and EGP resource catalogs.           |
| Run Preset                    | Run a sequence of engineering operations.                          |
| Open Result                   | Open a file generated during the current extension session.        |
| Configure MiniCAD and EGP     | Select the CLI or desktop executable for either application.       |
| Open Settings                 | Open the extension settings.                                       |
| Add Scenario                  | Create a scenario in the workspace database.                       |
| Refresh Scenarios             | Reload the list of scenarios.                                      |
| Edit Scenario                 | Open the selected scenario in the JSON editor.                     |
| Delete Scenario               | Remove the selected scenario.                                      |
| Clear Custom Scenarios        | Remove the workspace’s custom scenarios.                           |
| Repeat Run                    | Repeat a recorded run using the current application settings.      |
| Copy diagnostics              | Copy timing, recent steps and failure details from Run History.     |
| Clear Run History             | Remove the history entries and keep generated files.               |

## Workflows

Use **CAD/CAM: Run Preset** to select a built-in workflow.

| Preset                                      | Result                                                                 | Required application(s) |
| ------------------------------------------- | ---------------------------------------------------------------------- | ----------------------- |
| CAD recipe → DXF → SVG                      | DXF drawing and SVG preview from a CAD recipe.                         | MiniCAD                 |
| 3D recipe → model → STEP                    | STEP model and geometry report from a 3D scene recipe.                 | MiniCAD                 |
| Drawing → 3D model → STEP                   | STEP model from closed DXF profiles, extruded to the chosen thickness. | MiniCAD                 |
| 3D scene → CAM project                      | CNC project with reference geometry from a selected scene body.        | MiniCAD                 |
| Drawing → CAM → NC                          | CAM project and FANUC NC program from a drawing and CAM recipe.        | MiniCAD                 |
| NC → EGP analysis                           | JSON report for an NC program.                                         | EGP                     |
| MiniCAD CAM → NC and stock → EGP simulation | NC program and stock-removal simulation from saved CAM operations.     | MiniCAD and EGP         |

For example, create a drawing with **CAD recipe → DXF → SVG**, then select its geometry and enter machining parameters in **Drawing → CAM → NC**. Open the resulting CNC project with **MiniCAD CAM → NC and stock → EGP simulation** to complete the modeled EGP verification and save its report. Use **Simulate NC** in playback mode to open the result in the desktop simulator.

Custom workflows are defined as individual JSON objects in the Custom Scenarios editor. Workflow steps run in sequence and stop on the first error. Completed results remain available.

## Results

The **CAD/CAM** output channel shows command output, diagnostics, exit codes and result paths. Running commands can be cancelled using the progress notification.

The save dialog starts in the working directory. For presets with several outputs, enter one output folder and the preset writes its files there. Use `cadcam.outputDirectory` to set another default. Existing output files can be replaced. EGP batch export requires a destination outside the input folder.

For expanded NC export and batch NC export, the **Target post profile** field offers SINUMERIK 840D (`.mpf`) and HEIDENHAIN iTNC 530 (`.h`) for milling programs. Agent and CLI requests use `parameters.targetProfile` with `sinumerik_840d` or `heidenhain_itnc530`. **Auto** leaves the choice of controller to EGP.

Use **CAD/CAM: Open Result** for generated files. DXF, DWG, STEP/STP, STL, PDF and saved MiniCAD CNC projects open in the built-in viewers. JSON, CSV, TXT and HTML results open in the editor. Machining simulations open in EGP.

## Settings

Open [Extension Settings](#quick-start) from the gear menu or search for `@ext:MaestroFusion360.cadcam-vscode` in Settings.

| Setting                   | Description                                                                                                                                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cadcam.minicad.cliPath`  | MiniCAD CLI path. When empty, detect the Windows setup installation, then use `minicad_cli` on `PATH`.                                                                                                                                                     |
| `cadcam.egp.cliPath`      | EGP CLI path. The default CLI on `PATH` is `easy_gcode_plot_cli`.                                                                                                                                                                                          |
| `cadcam.minicad.guiPath`  | MiniCAD desktop executable for opening drawings and CNC projects. When empty, detect the Windows setup installation.                                                                                                                                       |
| `cadcam.egp.guiPath`      | EGP desktop executable for simulations with an explicitly selected machine language.                                                                                                                                                                       |
| `cadcam.workingDirectory` | Working directory. Defaults to the workspace folder.                                                                                                                                                                                                       |
| `cadcam.outputDirectory`  | Default results directory. An empty setting uses the working directory.                                                                                                                                                                                    |
| `cadcam.presetsPath`      | Legacy preset file for import into the scenario database. Defaults to `.cadcam/presets.json`.                                                                                                                                                              |
| `cadcam.pdf.gostStrokes`  | Export GOST lettering as polylines for viewers without SHX fonts. Off by default. Enabling this prevents editing the exported lettering as text.                                                                                                           |
| `cadcam.fontsPath`        | Folder with GOST SHX or LibreCAD LFF drawing fonts. Empty uses the extension's bundled `resources/fonts`; relative paths use the workspace folder, and `${workspaceFolder}` is supported. Custom files take precedence over the bundled OpenGost fallback. |

Relative executable paths with directory separators are resolved from the workspace folder. A bare executable name uses `PATH`. Relative request inputs, outputs, native arguments and `outputDirectory` are resolved from the requested `cwd` (relative to `workspaceFolder`), or `cadcam.workingDirectory` if no `cwd` is supplied. A preset's explicit step directory or a configured launcher `cwd` controls relative native tokens within that step; explicit request paths in preset fields are resolved before that override.

For the standalone `cadcam` CLI, set `CADCAM_MINICAD_LAUNCHER` or `CADCAM_EGP_LAUNCHER` to an executable path or a JSON launcher object. A JSON-encoded path string is also accepted. For `expand-template`, `locale` in the request or `CADCAM_LOCALE` (`en` or `ru`) selects the language of template constraint messages; otherwise the system locale is used.

Commands and presets allow existing output paths. The extension enables `--overwrite` for native commands that support it when an output already exists.

## Parameterized recipe templates

Use `#cadcamListTemplates`, `#cadcamGetTemplate`, and `#cadcamExpandTemplate` in VS Code Chat to discover and expand packaged CAD, 3D and CAM templates. Expansion validates parameters and returns a version-1 recipe without writing files or running MiniCAD. Review the resolved parameters and save the JSON in the workspace before running a CAD/CAM command. See [template library](templates.md) and [suggested agent instructions](template-agent-prompt.md).

## Chat

CAD/CAM Tools exposes 23 VS Code language model tools and an optional local MCP server. Open the **Tools** picker in Chat **Agent** mode, search for `cadcam` and enable the `cadcam_*` tools, then use `#cadcam...` names or natural language. Start any machining request with `#cadcamAgentGuide` or read the [universal agent instructions](agent-guide.md); the same content is available to MCP clients as resources `cadcam://guide`, `cadcam://instructions` and `cadcam://examples`. There is no separate CAD/CAM Tools group: VS Code requires a proposed API for `languageModelToolSets`, so this extension declares tools individually. If the tools are missing, install the latest VSIX and run **Developer: Reload Window**. The user guide is [Tools in Chat](chat-tools.md); the technical reference and verification notes are in [agent discovery](agent-discovery.md) and the [verification report](chat-tools-verification.md).

| Prompt reference         | Purpose                                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `#cadcamCreateDrawing`   | Create an editable 2D DXF directly in the Drawing Editor (geometry, GOST dimensions, fits/tolerances, hatching) |
| `#cadcamCreate3DModel`   | Build a STEP/STP/STL model from an inline scene recipe                                                          |
| `#cadcamGenerateCam`     | Generate CAM operations and a CNC project from an existing drawing and an inline CAM recipe                     |
| `#cadcamPostprocess`     | Postprocess an existing CNC project with MiniCAD (FANUC, SINUMERIK 840D, HEIDENHAIN iTNC 530, AMADA)            |
| `#cadcamListCommands`    | Return compact command search, exact command schemas or a recipe contract                                       |
| `#cadcamRunCommand`      | Execute any other catalog command, preset or native MiniCAD/EGP command                                         |
| `#cadcamAnalyzeEditor`   | Analyze the active NC editor with EGP, including unsaved edits                                                  |
| `#cadcamInspectPdf`      | Read text and vector geometry from a PDF page                                                                   |
| `#cadcamConvertPdfToDxf` | Convert a vector PDF page to DXF and inspect it with MiniCAD                                                    |
| `#cadcamListTemplates`   | Find packaged parametric CAD/CAM/3D templates                                                                   |
| `#cadcamGetTemplate`     | Read a template's parameter schema and constraints                                                              |
| `#cadcamExpandTemplate`  | Expand confirmed parameters into a version 1 recipe without running MiniCAD                                     |

Routing is deliberate: a new 2D drawing goes straight to `#cadcamCreateDrawing`; a new simple 3D primitive goes to `#cadcamCreate3DModel`; an existing drawing to CAM/NC starts with `#cadcamListCommands` and `workflow: "drawing-cam"`, then `#cadcamGenerateCam` and `#cadcamPostprocess`. Templates are for parameterized parts and ready-made recipes, not a mandatory first step for every new drawing. `#cadcamRunCommand` remains the escape hatch for the full catalog.

The Command Palette and chat tool catalogs are separate: native commands remain available via `#cadcamRunCommand`; machining rules, tool selection and project tool copying have dedicated chat tools. The graphical library editor is a UI command.

Configure `cadcam.minicad.cliPath` and `cadcam.egp.cliPath` for the routes that invoke the CLIs. All tools require a trusted workspace and keep the workspace path checks. Side-effecting tools return compact `prepareInvocation.confirmationMessages`; VS Code renders its standard confirmation (inline in Chat, or a standard dialog for direct `vscode.lm.invokeTool` calls) without recipe JSON in the message. Read-only tools do not add extension confirmation messages. Chat support requires an agent that consumes VS Code language model tools and forwards extension tools to the model; the extension cannot force a particular model to call a tool. The repo's real Extension Host verification used the actual MiniCAD/EGP CLIs and `vscode.lm.invokeTool`, but did not have a signed-in chat model, so autonomous model selection and `#` autocomplete UI remain unverified (see the [report](chat-tools-verification.md)).

Noninteractive VS Code requests are restricted to open workspace folders and the configured output directory; `workspaceFolder` must be within an open workspace. The LM tools use VS Code's tool confirmation (`prepareInvocation.confirmationMessages`): the confirmation text is a compact operation summary, while the executable, arguments, working directory and input details remain in the tool-call details. Scoped raw commands require known catalog arguments so that file paths can be checked. For standalone CLI calls, use `--restrict-workspace` before `list` or `run` to restrict paths to the current directory. These checks are not an OS sandbox: native applications retain their usual filesystem permissions, including paths referenced inside recipes and their own settings.

## Requirements and limitations

### CAM project panel (MiniCAD 0.9.40)

Open [fusion_sample.cnc](../examples/fusion_sample.cnc) to inspect the cutter alongside its cutting data.

1. Check **Adaptive** to isolate its passes, then expand the row with the arrow on the right.
2. Click **Show tool** (the cutter icon next to Refresh). The tool starts hidden. Choose **XZ** to see the cutting edges and shank in profile.
3. Drag the playback slider to follow T4, a 10 mm flat end mill. Click **Show tool** again to hide the model at the same step. The tool number stays visible beside the slider.

![Adaptive in XZ with the T4 cutting profile in gold, the shank in gray and the cutting parameters expanded](../resources/assets/fusion-detail.png)

Clear the **Adaptive** checkbox to follow tool changes across all six operations. The viewer uses the saved project tools. If a matching tool is missing, it can draw a simplified profile from the operation diameter or insert geometry. Use this view to inspect positioning. It does not check for collisions.

For a simpler example, open [plate.cnc](../examples/plate.cnc) and expand **Main pocket**.

The CNC preview keeps CAM changes in a draft. Expand **Setup** to edit the machine,
stock, work offset and postprocessor; **Project tools** edits the complete milling
and turning tool tables. Existing postprocessor options are retained. For older
projects without a stored tool table, opening Project tools reads MiniCAD's derived
table through `cam list --summary --json`. A tool used by an operation must be
reassigned before it can be removed.

Open the **…** menu in the CAM header for project actions. **Save** applies the draft
and writes the source project; **Discard** drops the draft and working copy.
**Refresh** reloads the preview.
Operation checkboxes select paths and action targets. Expand an operation to edit
its parameters in the CAM panel. Drag the operation grip or name to change the
order. Setup, tool tables and exports use
MiniCAD for validation and calculation.
**Undo** and **Redo** (`Ctrl+Z` / `Ctrl+Y`) step through individual draft changes to
operation parameters, order, Setup and tool tables without discarding the other
edits. **Discard** remains the full reset. Drag the panel's right edge to resize it. A
double-click restores the default width.

**Export Excel** writes the active-sheet Operations/Tools workbook to the selected
XLSX file. **Stock** calculates milling stock through the last checked
operation in project order, including preceding operations on its sheet; with no
checks it uses the active sheet. The scope is shown next to the controls when
operations are checked. The **Stock** button in the header also shows the scope on hover.
Click **Stock** again or press **Esc** to hide the model. **Clear selection** clears
the checks. **Postprocess** opens the standard postprocessing command for the
saved CNC project. Save CAM changes before postprocessing. New edits or
a different checked set invalidate the displayed remainder. Stale paths must be
recalculated. The stock preview does not verify material removal, the machine,
holders, fixtures or target part.
In **Stock** view, right-click the model surface and choose **Save As STL** to save
the displayed remainder. This writes the already calculated STL bytes without
starting MiniCAD again; a new calculation is not required.
While Excel export or stock removal is running, **Cancel** stops the native
calculation. Cancellation or export failure leaves the existing working copy,
draft and Undo/Redo history intact. When you close the last panel with unsaved edits,
choose **Discard CAM changes** to release the draft or **Cancel** to reopen the project.

Operation names and descriptions wrap without ellipses. Tool pickers use the saved
type and cutter diameter, for example `T6 — Face mill Ø50 mm`; default names such as
`Tool 6` are omitted, while custom names are retained.

Both exports use the current draft/working copy and leave the source CNC unchanged
until Save. Operations share the document queue and closing the panel cancels work.
Updating MiniCAD in place does not update an already running worker: reopen/reload the
extension window to use the new process. New project-editing capabilities require
MiniCAD 0.9.40. A missing worker/method can use the equivalent CLI command when that
command exists; native calculation errors are not retried through another path.

### Applications

- VS Code 1.101 or later on Windows or Linux. macOS is not tested or officially supported.
- No MiniCAD or EGP installation is required for the built-in DXF, DWG, STEP/STP, STL, PDF and MiniCAD `.cnc` project viewers.
- Local MiniCAD and/or EGP executables are required only for the corresponding engineering operations, NC toolpath previews and external application launches.
- A trusted VS Code workspace for previews and engineering commands.
- Automatic exchange supports FANUC milling and turning projects with a saved WCS Setup, valid stock and tools. Turning transfers cylindrical stock and the full FANUC tool word (logical T1 → T0101).
- Existing milling and turning manifests can be used with **Simulate NC** in playback or verification mode.
- Playback reports only the GUI submission. The automatic exchange preset completes modeled verification and saves `simulation-report.json`; it reports errors, rapid tool/stock contacts and remaining volume. Machine, holder, fixture and target-part verification are outside these models.

## EGP editor and simulation

Cylindrical milling stock requires MiniCAD 0.9.38 and EGP 2.9.9.

Run **CAD/CAM → Analyze active NC editor with EGP** or invoke `cadcam_analyze_editor` with an open source editor. The extension sends the current text to the local EGP CLI in a temporary file with the same extension. Problems shows line diagnostics. The result includes the previous analysis for this open document. Review the changes, edit the NC in the workspace and run again. Times exclude acceleration, tool changes and dwell. A review warning is a reason to inspect the program, not a collision verdict.

Refresh NC Preview after editing. It reads unsaved changes from the open editor. Segment navigation pauses when the editor version changes. With the source open beside Preview, select a line to highlight its repeated movements, click a visible path to reveal its line, or drag the trajectory slider to scroll the source to the current move. Arc Type changes source interpretation. Colours, dashed rapid moves, selection and playback update locally.

Drag the divider above diagnostics to resize the pane, or focus it and use the arrow keys. The **Kinematics** menu lists profiles from the configured EGP CLI. Selecting a profile switches the preview to Milling and recalculates the trace with that profile. Select **Kinematics** again to use EGP's default. The readout next to the trajectory slider shows the tool identifier reported by EGP for the current movement.

The row below the NC Preview toolbar shows the current motion endpoint **X/Y/Z** and arc values **I/J/K** in millimetres. Turning **X** uses the programmed diameter. The G18 **I** readout follows Easy G-Code Plot and shows the diameter-scaled relative center offset; the resolved arc geometry uses physical radii. **F** shows the feed resolved by EGP in the active feed mode, or **Rapid** for a G0 move.

Use `cadcam_list_commands` to inspect `egp.catalog`, then `cadcam_run_command` with the native command id and options. The updated EGP CLI is required. Library create/update operations persist between sessions. For a structured result call `egp.simulate` with `file`, `bundle`, `verify: true` and an optional `output` path. The EGP CLI must support `simulate --verify`. The milling check requires an OpenGL 4.3 context; an unavailable calculation returns an incomplete report rather than a passing verdict.

## Development and testing

Click the **globe** between Home and Settings in the **Commands** sidebar to open CAD/CAM Tools in your browser. The extension runs the bundled `scripts/dev-web.cjs` on a free loopback port using the VS Code language. Click again to reopen the same server. It stops when the extension unloads. The browser shares the VS Code cutting catalog and MiniCAD tool library, including NC Trace. Changes are persistent. After changing paths, click the globe again and reload old tabs. Use VS Code for library file import and export. Use `npm run dev:web` below for automatic rebuilds during development.

The globe uses the extension’s MiniCAD and EGP launchers (`cadcam.minicad.cliPath` and `cadcam.egp.cliPath`). After changing a path, click the globe again and reopen the editor. Standalone `npm run dev:web` uses the sibling MiniCAD checkout for scenes. To override it, set `CADCAM_MINICAD_PYTHON` and `CADCAM_MINICAD_ENTRY` to the absolute paths of the interpreter and `cad_cli.py`.

Run `npm run dev` to compile the extension and open a VS Code Extension Development Host window with this repository. Re-run it after code changes or reload the development window. `npm run build` packages the VSIX and removes stale technology database copies.

Run `npm run dev:web` to compile and serve the real WebView interfaces at a local HTTP address in the normal browser, without an Extension Development Host. The interface language follows the VS Code `locale` from `~/.vscode/argv.json` (English is the fallback); `--lang=en` or `--lang=ru` overrides it. The chooser lists the cutting-data editor, the in-memory tool library, the drawing and scene recipe editors, and the preview viewer for DXF, PDF, STEP, NC and CNC files. Use the **Open file** control (or drag and drop) on the chooser page to load another local file into the preview; no URL editing is required. Pass `--view=cutting`, `--view=tool-library`, `--view=drawing`, `--view=scene` or `--view=preview --file=examples/plate.dxf` to open a view directly, and add `--no-open` for agent use. NC preview needs the EGP CLI: it is detected from `../easy_gcode_plot` (`CADCAM_EGP_PYTHON` and `CADCAM_EGP_ENTRY` override the paths). The `cadcam.technology.database` source is not touched: the cutting editor uses a copy in `out/dev-web/catalog.sqlite3`; uploaded files stay in `out/dev-web/uploads`. Source changes under `src`, `resources` and `types` trigger a rebuild and reload the open pages. The server is also reachable by Playwright or Chrome DevTools MCP at the printed `http://127.0.0.1:<port>` address.

#### Local browser API

Start a local instance with `npm run dev:web -- --no-open --port=4173`. Use the printed base URL because a busy port can change the address. The browser adapter handles the following internal protocol.

| Request | Result |
| --- | --- |
| `GET /view/<view>` | HTML with a new session ID in the adapter script URL. The preview accepts a repository-relative `file` query parameter. |
| `GET /__dev/events?session=<id>` | Server-sent events for this session, starting with queued messages. |
| `POST /__dev/message?session=<id>` | A JSON message. HTTP 200 with body `ok` acknowledges dispatch. Read the event stream for results and application errors. |
| `POST /__dev/upload?name=<filename>` | Send raw file bytes. The JSON response contains the relative path in `file`. |
| `GET /__dev/fs/<path>` | Repository file bytes, with range support for partial reads. |

Drawing, scene and preview messages use a nonempty string `type`, such as `{"type":"ready"}` for drawing. The tool library uses `action`, such as `{"action":"ready"}`. Cutting data accepts the JSON string `"load"` or a change object with `action`, `id` and `revision`.

Malformed JSON and invalid message envelopes return 400. A disallowed host or POST origin returns 403. Unknown views and missing or expired session IDs return 404. Reload the view after a server restart to obtain a new session.

#### Development checks

Run `npm run check` for ESLint, Prettier, drawing checks and compilation. ESLint covers source, tests and scripts and checks for unhandled promises in the web server. Run `npm test` for the default suite. After compilation, run `node --test test/webHost.test.cjs` to check the browser API alone.

Run `npm run test:native -- ../minicad ../easy_gcode_plot` with both source checkouts and their installed Python environments in `.venv`. The command runs the full test suite with the real engines and fails if an interpreter or CLI entry point is missing. For the extension host test with EGP, set `CADCAM_EGP_PYTHON` and `CADCAM_EGP_ENTRY` to the absolute paths of the interpreter and `cli_main.py`, then run `npm run test:vscode`.

To require native tests before packaging on pushes to `main` and release tags, set the GitHub Actions repository variables `CADCAM_MINICAD_REPOSITORY` (owner/repository) and `CADCAM_MINICAD_REVISION` (full commit SHA). For a private checkout, provide `CADCAM_MINICAD_READ_TOKEN` with read access to that repository. Pull requests run the portable suite without this token.
