# Example recipes

Sample inputs for the CAD/CAM commands. Paths in the commands below are relative
to the repository root; the examples are also included in the packaged extension.

## CAD recipes (version 1)

| File | Contents |
| --- | --- |
| `drawing.json` | Minimal recipe: one rectangle on the `OUTLINE` layer. |
| `plate.json` | 200 x 100 plate with a pocket, two hole layers (`HOLES10`, `HOLES6`) and centre lines on `NOTES`. |

```powershell
minicad cad apply --new --recipe examples/plate.json -o out/plate.dxf --json
```

## CAM recipes (version 1)

The CAM recipes below select geometry by layer, so use the drawing produced from
`plate.json`.

| File | Contents |
| --- | --- |
| `milling.json` | Outside contour for `drawing.json` (`OUTLINE`). |
| `drilling.json` | G83 drilling of the 10 mm holes (`HOLES10`). |
| `pocket.json` | Pocket on `POCKET`. |
| `cam-plate.json` | Combined drilling (10 mm and 6 mm), pocket and outside contour with three tools. |

```powershell
minicad cam generate out/plate.dxf --recipe examples/cam-plate.json -o out/plate.cnc --json
minicad cam postprocess out/plate.cnc -o out/plate.nc --json
```

## 3D scene recipes (version 1)

| File | Contents |
| --- | --- |
| `scene.json` | One box primitive. |
| `bracket.json` | Box with four drilled holes built with boolean cuts. |
| `scene-actions.json` | Chamfer, pivot, position, rectangular array and section actions. |

```powershell
minicad 3d stats examples/bracket.json --json
minicad 3d apply examples/bracket.json --object part -o out/bracket.step --json
```

DXF profiles can be extruded or revolved without a scene recipe:

```powershell
minicad 3d extrude out/plate.dxf --thickness 10 -o out/plate.step --json
```

## Presets

`presets.json` contains workspace presets for the CAD/CAM extension: a CAD recipe
to EGP analysis workflow and a plate recipe to STEP workflow. Copy the file to
`.cadcam/presets.json` in the workspace, or point `cadcam.presetsPath` at it.
