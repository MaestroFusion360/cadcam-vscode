# CAD/CAM Tools for VS Code

<!-- markdownlint-disable MD033 -->

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="resources/assets/cadcam-vscode.png">
    <img src="resources/assets/cadcam-vscode.webp" alt="NC preview showing the 8 mm end mill T2 following the pocket contour in the Fusion sample">
  </picture>
</p>

CAD/CAM Tools is a Visual Studio Code extension with built-in viewers for engineering drawings, 3D models and PDF documentation, and optional integration with CAD/CAM applications for automated engineering workflows.

**DXF, DWG, STEP (STP), STL, PDF and saved MiniCAD `.cnc` projects can be viewed directly in VS Code after installing the extension. Neither MiniCAD nor Easy G-Code Plot (EGP) is required for these viewers. They work locally and offline.**


## Quick start

Select the home icon in **CAD/CAM → Commands** or run **CAD/CAM: Getting Started** from the Command Palette. Choose an offline example or open your own file from Explorer.

### PDF viewer and conversion

Open [plate.pdf](examples/plate.pdf) and select text directly on the drawing. **Export TXT** saves the document’s embedded text. **DXF** converts the current vector page into editable drawing layers. Choose **1:1** for this example and check the 200 × 100 mm outline. Both exports work locally without MiniCAD or EGP. Scans without a text layer require OCR.

![PDF viewer with page navigation, Export TXT and DXF](resources/assets/pdf.png)

### Drawing and layers

Open [plate.dxf](examples/plate.dxf) and hide NOTES to remove the centre lines. Use **Create Drawing** or **Edit Drawing Geometry** to edit geometry and **Save DXF** to export a local copy.

![Drawing Editor with the selected hole, layers and entity properties](resources/assets/drawing-editor.png)

### Scene Editor and 3D inspection

Rotate [fusion_sample.step](examples/fusion_sample.step) with the mouse or use the view cube to check a face. Toggle **Wireframe** to inspect the pocket and stepped holes. In STEP/STP, open **Section** in the viewport, choose X, Y or Z, then drag the slider or enter a position in mm. Reverse the cut with ⇄. The highlighted contour follows the preview mesh. Open [fusion_sample.cnc](examples/fusion_sample.cnc) alongside it to compare the saved toolpaths.

Run **Build 3D Model** and open [bearing-housing.json](examples/bearing-housing.json). MiniCAD CLI builds a ribbed housing with a six-hole flange, a stepped bore and four counterbored mounting holes. Select **Housing** in the body tree to see the last Boolean cut. [Explore the bearing seats and export STEP](examples/README.md#bearing-housing).

![Scene Editor with the finished bearing housing and final Boolean cut](resources/assets/scene-editor.png)

### CAM project

Open [fusion_sample.cnc](examples/fusion_sample.cnc) to review six operations from facing to drilling. Select **Adaptive** to isolate its toolpath, expand the row to inspect cutting parameters and drag the playback slider to follow the passes. Drilling cycles may be schematic. Focus the expansion arrow and use Alt+↑/↓ to move an operation.

Click **Show tool** (the cutter icon next to Refresh) to display the active tool. Drag the slider to follow tool changes. Click the icon again to hide the tool without moving the slider. For a side view, [switch to XZ and inspect the Adaptive cutter](docs/commands.md#cam-project-panel-minicad-0940).

![Fusion sample in XY with all six toolpaths and drill T6 at the final position](resources/assets/cnc.png)

### NC tool preview

In NC, MPF or H preview, click **Tool** to read the MiniCAD Tool Library and show the tool at the current motion. The viewer matches a unique tool number or name within the active machining class. For Fanuc turning, T0101 uses tool 01. Choose a tool manually to override a match for the current identifier until reload. Milling profiles use the fixed Z axis and turning inserts use the ZX footprint. This is a visual aid only.

### Tool Library

Open **CAD/CAM: Tool Library** to review saved milling and turning tools with their live geometry preview and native MiniCAD parameters. Combine search terms such as `Ø10 FL>=20 Z4` to filter by diameter, flute length and tooth count.

![Tool Library showing a 10 mm ball end mill with two teeth and a maximum feed of 0.06 mm per tooth](resources/assets/tool-library.png)

### Materials and cutting data

Open **CAM → Materials and cutting data** to maintain workpiece and cutting materials, cutting rates and machining rules.

New cutting rates start as drafts. Enable **Use for automatic tool selection** when a rate is ready. Under **Machining rules**, order the preferred operations and alternatives for each feature. [See the catalog guide](docs/machining-knowledge.md).

Old machining rules and cutting data are not migrated.

![Materials and cutting data with the ISO K / Carbide adaptive clearing rate](resources/assets/cutting-data.png)

## Connect MiniCAD and Easy G-Code Plot

1. Open a trusted workspace. Run **CAD/CAM: Configure MiniCAD and EGP** to select the applications you use.
2. On **Getting Started**, choose **Refresh paths** to check executable locations. **Test both CLIs with --help** starts each available CLI and checks its exit status. Desktop programs are located without launching them.
3. Choose an operation in the sidebar. Clear **Filter by active file** to see commands for other formats.

| Task | Application |
| --- | --- |
| Local viewers, drawing edits, Save DXF and PDF text extraction and vector PDF to DXF | Built in |
| Apply a drawing, build a solid, calculate CAM or postprocess | [MiniCAD CLI](https://github.com/MaestroFusion360/minicad-site) |
| Preview NC files, analyse or convert G-code | [EGP CLI](https://github.com/MaestroFusion360/easy_gcode_plot) |
| Open native projects or run machining simulation | MiniCAD or EGP desktop |

## Connect an MCP client

Open a trusted local workspace in VS Code. The server starts automatically. Add a custom MCP server with these settings.

| Field | Value |
| --- | --- |
| Name | `cadcam` |
| Type | `Streamable HTTP` |
| URL | `http://127.0.0.1:42729/mcp` |

Leave authentication and headers empty. If the port is busy, find the actual URL in **View > Output > CAD/CAM**.

Any local process can request tools while the window is open. Close the window to stop the server.

## Documentation

- [MCP verification results for all 22 tools](docs/mcp-verification.md)
- [Command reference, editors and settings](docs/commands.md)
- [Examples and recipes](examples/README.md)
- [Chat tools](docs/chat-tools.md) and [agent discovery](docs/agent-discovery.md)
- [Machining rules, tool library and cutting data](docs/machining-knowledge.md)
- [Parameterized templates](docs/templates.md)
- [Build and test](docs/commands.md#development-and-testing)

## License

GNU General Public License v3.0 only. See [LICENSE](LICENSE) for the full text,
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for bundled components, and
[SOURCE.md](SOURCE.md) for the corresponding source and build instructions.
