# Example recipes

Sample inputs for the CAD/CAM commands. Paths in the commands below are relative
to the repository root; the examples are also included in the packaged extension.

## Explore a complete milling sequence

Open [fusion_sample.step](fusion_sample.step) beside [fusion_sample.cnc](fusion_sample.cnc) to compare the model with the saved toolpaths. The six saved operations are Face, Adaptive, Contour2D, Pocket, Bore and Drilling. Check **Adaptive** to isolate the clearing passes, then clear the selection to restore the complete path. Expand a row to inspect its parameters. Viewing saved paths works offline. Recalculation requires MiniCAD CLI.

## Inspect a plate without external applications

1. Open [plate.dxf](plate.dxf). The outline is 200 × 100 mm. Toggle NOTES to hide the two centre lines.
2. Check HOLES10 for four Ø10 holes and HOLES6 for two Ø6 holes. The pocket measures 80 × 40 mm.
3. Open [plate.cnc](plate.cnc) beside the drawing. The saved paths cover two drilling operations, the pocket and an outside contour. The contour stops at Z = −3 mm in 10 mm stock. This example does not cut the part free.

To regenerate the project, keep [plate.cam.json](plate.cam.json) next to the DXF. This file identifies the saved drawing. The separate [cam-plate.json](cam-plate.json) recipe defines the machining operations. Use a fresh output directory to avoid overwriting existing work.

The PowerShell examples assume the MiniCAD CLI is available as `minicad_cli` on PATH. On Windows, use `& 'C:\path to\minicad_cli.exe'` in its place for an absolute path.

```powershell
New-Item -ItemType Directory -Force out | Out-Null
minicad_cli cam generate examples/plate.dxf --recipe examples/cam-plate.json -o out/preview.cnc --json
```

## Extract text and convert a PDF drawing

Open [plate.pdf](plate.pdf). Choose **Export TXT** and look for MOUNTING PLATE in the result. Choose **DXF**, use scale 1:1 and save as `plate-from-pdf.dxf` to keep the original example intact. Check the six circles and the 200 × 100 mm outline. The page frame, dimensions and title block are also drawing entities. Exclude these from machining selections.

## Bearing housing

1. Run **CAD/CAM: Build 3D Model** and open [bearing-housing.json](bearing-housing.json). The recipe is self-contained. **Export STEP** writes the visible housing locally. **Apply** sends the recipe to MiniCAD.
2. Select **Front bearing** in the body tree. Its 23.5 mm radius defines the front seat. **Rear bearing** defines the opposite seat. Both open into a 34 mm through bore.
3. Select **Housing** to inspect the finished solid. The 164 × 80 mm foot has four Ø11 through holes with Ø18 counterbores. The flange carries six Ø6.5 holes on a Ø72 bolt circle.

![Bearing housing in the Scene Editor](../resources/assets/scene-bearing-seat.png)

To export the final body from the repository root, run

```powershell
New-Item -ItemType Directory -Force out | Out-Null
minicad_cli 3d apply examples/bearing-housing.json --object Housing -o out/bearing-housing.step --json
```

## Edit the examples

- Run **Edit Drawing Geometry**, open [plate.dxf](plate.dxf) and select the upper-left hole. The properties panel shows the circle on HOLES10.
- Run **Build 3D Model** and load [scene-actions.json](scene-actions.json) to inspect the chamfer, array and section.

## Plate drawing and CAM recipes

[plate.json](plate.json) defines the outline, pocket, hole groups and centre lines. [cam-plate.json](cam-plate.json) selects the machining geometry by layer for drilling, pocketing and contouring with three tools.

```powershell
minicad_cli cad apply --new --recipe examples/plate.json -o out/plate.dxf --json
minicad_cli cam generate out/plate.dxf --recipe examples/cam-plate.json -o out/plate.cnc --json
minicad_cli cam postprocess out/plate.cnc -o out/plate.nc --json
```

## 3D scene recipes (version 1)

| File | Contents |
| --- | --- |
| `bearing-housing.json` | Ribbed bearing housing with two seats and a drilled flange. |
| `scene-actions.json` | Chamfer, pivot, position, rectangular array and section actions. |

```powershell
minicad_cli 3d stats examples/bearing-housing.json --json
minicad_cli 3d apply examples/bearing-housing.json --object Housing -o out/bearing-housing.step --json
```

DXF profiles can be extruded or revolved without a scene recipe:

```powershell
minicad_cli 3d extrude out/plate.dxf --thickness 10 -o out/plate.step --json
```

## Custom scenarios

Each entry in [`presets.json`](presets.json) can be used as the body of a custom
scenario in CAD/CAM Tools. Create a scenario, keep the ID assigned by the
extension, and copy the other fields from the example. With this repository
open as the workspace, the sample input paths still work when the working
directory changes. Choose a new output folder for each run.

| Scenario | What it produces |
| --- | --- |
| CAD recipe to EGP analysis | A DXF, a CAM project, a FANUC program and an analysis report from `plate.json` and `cam-plate.json`. |
| Plate recipe to STEP | A DXF and a STEP model from `plate.json`, with an adjustable extrusion depth. |
| Export and inspect a STEP body | The `Housing` body from `bearing-housing.json` as a STEP file, plus a properties report generated by reading back that file. |
| Trace NC before and after conversion | A Sinumerik MPF converted from `fanuc-mill.nc` and two JSON traces for reviewing the source and converted trajectories. |
