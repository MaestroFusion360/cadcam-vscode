# Parameterized recipe templates

The library is a read-only, packaged layer above version 1 MiniCAD recipes. No changes to MiniCAD, recipe syntax, dependencies or the existing Scene Editor are required.

## API

- `cadcam_list_templates`: optional `query`, `tags`, `category`.
- `cadcam_get_template`: `id`; returns the parameter schema and metadata without expanding the recipe.
- `cadcam_expand_template`: `id`, optional `values`; returns `recipe`, `parameters`, `errors`, `validation`, `nativeValidated: false`. It neither writes files nor launches the CLI.

The expression grammar permits numeric literals, named parameters, parentheses, unary minus, `+ - * /`, two-argument `min`/`max`, one-argument `abs`, and one comparison (`< <= > >=`) at the constraint root. The entire JSON string must be a `${expression}` placeholder. A direct parameter placeholder preserves boolean and choice-string values. No string interpolation, property access, general-purpose loops, variable assignment or arbitrary code. Parameter names are snake_case. Expressions are limited to 256 characters and nesting 24; expansion is bounded to 10,000 nodes and depth 40. JSON numbers are rounded to nine decimal places; negative zero is normalized.

Each `templates/<id>/template.json` has bilingual metadata, type and range information, constraints, a native recipe, an exact operation list and notes. CAM templates also declare a drawing template and its layers. `golden.json` stores the default values, the expanded recipe and selected MiniCAD CLI report fields. The STL SHA-256 field applies to scene exports. Default values are examples, not engineering recommendations.

## Existing examples

| Example | Template | Parameters | Default recipe |
| --- | --- | --- | --- |
| `examples/bracket.json` | `bracket` | `width`, `height`, `thickness`, `hole_radius`, `edge_offset`, `below`, `above` | Equal to original JSON |
| `examples/cam-plate.json` | `cam-plate` | `width`, `height`, `stock_thickness`, `margin`, `endmill_diameter`, `endmill_speed`, `endmill_feed`, `endmill_plunge`, `drill10_diameter`, `drill10_speed`, `drill10_feed`, `drill10_plunge`, `drill6_diameter`, `drill6_speed`, `drill6_feed`, `drill6_plunge`, `drilling_1_bottom`, `drilling_1_peck_depth`, `drilling_2_bottom`, `pocket_3_bottom`, `pocket_3_stepover`, `contour_4_bottom` | Equal to original JSON |
| `examples/drawing.json` | `drawing` | `width`, `height` | Equal to original JSON |
| `examples/drilling.json` | `drilling` | `width`, `height`, `stock_thickness`, `margin`, `diameter`, `speed`, `feed`, `plunge`, `bottom`, `peck_depth` | Equal to original JSON |
| `examples/milling.json` | `milling` | `width`, `height`, `stock_thickness`, `margin`, `diameter`, `speed`, `feed`, `plunge`, `bottom` | Equal to original JSON |
| `examples/plate.json` | `plate` | `width`, `height`, `pocket_width`, `pocket_height`, `edge_offset`, `hole_radius`, `small_offset`, `small_radius` | Equal to original JSON |
| `examples/pocket.json` | `pocket` | `width`, `height`, `stock_thickness`, `margin`, `diameter`, `speed`, `feed`, `plunge`, `bottom`, `stepover` | Equal to original JSON |
| `examples/scene.json` | `scene` | `width`, `height`, `thickness` | Equal to original JSON |
| `examples/scene-actions.json` | `scene-actions` | `width`, `height`, `thickness`, `chamfer`, `position_x`, `position_y`, `position_z`, `nx`, `ny`, `pitch_x`, `pitch_y`, `section_z` | Equal to original JSON |

## New templates

| Template | Category | Design |
| --- | --- | --- |
| `drilling-pattern` | cam | Drilling hole grid |
| `flange-2d` | cad | Flange with variable circular bolt hole pattern |
| `flange-3d` | scene | Flange with circular bolt array |
| `l-bracket` | scene | L-shaped bracket |
| `plate-with-hole-grid` | cad | Plate with variable rectangular hole grid |
| `plate-with-holes` | scene | Plate with rectangular hole array |
| `pocket-rect` | cam | Rectangular pocket milling |
| `slot-plate` | cad | Plate with oblong slot |
| `stepped-block` | scene | Stepped block |

## Decisions and limitations

- The original `bracket.json` and `plate.json` must expand to exactly the same JSON objects as their examples. The plate uses template-only circle arrays that expand to the same original actions. Replacing the bracket’s repeated native actions with a native array would violate that acceptance criterion. The originals are unchanged. The new `plate-with-holes` and `flange-3d` templates use `rectangular_array` / `circular_array` with `source_action` and require the MiniCAD version that implements feature arrays. They use a Boolean cut as the source, avoiding assumptions about face indices.
- CAD template recipes may contain a template-only `op: "array"` marker for a circle seed. `kind: "rectangular"` takes `rows`, `columns`, `dx`, `dy`; `kind: "circular"` takes `count`, `sweep`, `pivot`. Both take `seed` (a native `circle` action). Expansion calls the Drawing Editor’s existing `rectangularArrayOffsets`, `circularArrayAngles` and geometry helpers, bundled for Node by `prepare-preview.cjs`. The resulting v1 recipe contains ordinary `circle` actions only; `requires` lists native operations, not the marker. The plate grid uses `nx`/`ny`, the flange uses `bolt_count`. Array counts include the original, and the full expanded action list is limited to 10,000. Overlapping or touching circles within an array are rejected; circular spacing is checked using the actual center distances. The original pocket plate retains its six-hole layout.
- Local CAD/scene validation uses `validateCad` and `validateEditorScene` (which calls `validateScene`). CAM has no equivalent complete client-side validator; the local result checks the envelope, operation kinds, tool references and declared source layers only. It is not native CAM validation. The CAM tool sizes and stock dimensions are not automatically synchronized with a separately expanded drawing; confirm consistency before running.
- The 3D flange and plate array tests compare the volumes reported by MiniCAD with the volumes calculated from the plate, bore and hole dimensions. The flange uses conservative chord constraints. STL hashes record the output of the tested CLI build and may differ with tessellation or exporter changes.
- The English system prompt is supplied in [template-agent-prompt.md](template-agent-prompt.md). It is not automatically installed as a system instruction in any model. The tool descriptions in `package.nls.json` and `package.nls.ru.json` carry the discovery guidance that VS Code can expose to the agent before a call. For an existing DXF/DWG/CNC, use the drawing-CAM workflow and inspect the actual geometry before choosing a template or constructing a custom recipe. The existing model tool has no general recipe-file writer; save expanded JSON in VS Code after approval, then invoke the native command.

## Changed files

- `src/templates/{expression,expand,library,tools,cadArrays}.ts`
- `resources/recipe-editor/drawing-editor/geometry/template-arrays.js`, `scripts/prepare-preview.cjs`
- `src/{extension,commands,opCatalog}.ts`
- `package.json`, `package.nls.json`, `package.nls.ru.json`, `l10n/bundle.l10n.ru.json`
- `templates/<id>/{template,golden}.json` (18 templates)
- `test/templates.test.cjs`
- `docs/templates.md`, `docs/template-agent-prompt.md`, `README.md`

## Native golden results

All 18 default recipes and one alternative parameter set per template were run with the Windows MiniCAD CLI executable (SHA-256 `f307b28c430851ab75abf3902f381a0fc4ec4b7d71bef1e43f193ee0792149ae`). CAD statistics come from `cad apply --new` followed by `inspect --geometry`. The original plate has open guide lines on `NOTES`, which are recorded in the inspection results.

Scene statistics come from `3d stats`. Scene hashes cover the STL exported by `3d apply --all`. CAM statistics come from `cam generate` with a drawing generated from each declared source template. CAM generation verifies the tested toolpaths and selected layers. Postprocessing and machining were outside these checks.
