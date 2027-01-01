# CAD/CAM agent instructions and examples

This is the human-readable copy of the universal machining algorithm in
[`src/technology/agentGuide.ts`](../src/technology/agentGuide.ts). The same guide is returned at runtime through
**both** integration paths:

| Access path | How an agent reads it |
| --- | --- |
| VS Code Language Model Tools | Call `cadcam_agent_guide` (`#cadcamAgentGuide`). Pass `format: "markdown"` for readable text or omit it for JSON. |
| VS Code drawing-CAM discovery | Call `cadcam_list_commands` with `workflow: "drawing-cam"`. The response includes `guide` with the defaults, feature map, steps and validation rule. |
| MCP tool | The MCP server forwards `cadcam_agent_guide` to the same Language Model Tool handler. |
| MCP resources | Read `cadcam://guide` (complete JSON), `cadcam://instructions` (Markdown) or `cadcam://examples` (JSON). |

Tool names are identical in both integrations. Do not change the confirmation or default policy because the client
changed.

## Defaults — apply without asking

| Item | If the user did not specify it |
| --- | --- |
| Stock | Axis-aligned bounding box of the finished part in model coordinates, **no machining allowance**. Format: `[xmin, xmax, ymin, ymax, zmin, zmax]`. |
| Workholding | Assume clamping from below or outside. Do not ask about a vise, clamps, fixtures or their dimensions. |
| Tools | The agent chooses. Run `cadcam_machining_rules` and `cadcam_select_tool` with measured geometry, the material and approved profiles; use the first fully screened candidate that fits the available space. Do not ask which tool or diameter to use. |
| Machine limits | Omit `maxRpm` and `maxFeedMmMin` unless the user stated limits. The selector uses approved profile values without machine-limit clamping and returns candidates. Do not ask for maximum spindle speed or feed. |
| Postprocessor | Select automatically — see the mapping below. Default is `fanuc`. |
| Confirmation | Do not ask the user to confirm the plan, stock, tools, cutting data, postprocessor or each operation. Assemble one recipe and run validation, generation, verification and postprocessing in the same turn. Ask at most one consolidated question only if neither the request nor the files determine the material or a geometry fact. |

`needs_input` from `cadcam_select_tool` means that geometry facts or approved catalog profiles are missing. It is not a
reason to ask the user for machine limits.

## Postprocessor mapping

| User says | `postprocessor` | Output |
| --- | --- | --- |
| nothing, or FANUC | `fanuc` (default) | `.nc` |
| iTNC, iTNC 530, Heidenhain | `itnc530` | `.h` |
| Sinumerik, Sinumerik 840D, 840D sl, Siemens 840D | `sin840d` | `.mpf` |
| AMADA laser | `amada_laser` | `.nc` |
| explicitly "saved setup" | `Saved Setup` | project-dependent |

Do not ask for the controller version when the user names a family. `cadcam_postprocess` defaults to `fanuc` when
`postprocessor` is omitted.

## XY feature map for STEP/STP/STL

A bounding box and a single projection are not a feature map. For a solid:

1. Call `cadcam_inspect_model` with a STEP/STP `source`. Read the [B-Rep height map](afr.md).
   Use `heightPoints` to check the first surface at specific XY positions. STL has no B-Rep map.
2. For CAM request `TOP` in a new `outputDirectory` in the same call. Read `heightMap.topMatches` and
   the returned `contour_details` for complete handle groups.
3. Build a feature map on the **XY/TOP** view. Every CAM `select.handles` value must come from the TOP DXF; handles from
   sections and side views belong to other files.
4. Measure every Z level from FRONT/RIGHT or section views or from model face Z values. Never infer depth from one XY
   projection. If a Z level remains unresolved, export another section or inspect the model topology. Do not ask the
   user to draw a section.

Recognized feature types:

| `type` | Recognition | Required data |
| --- | --- | --- |
| `hole` | Check the material side, cylindrical wall and bottom or exit. A circle in TOP can also be a boss. | `center`, `diameter`, `zTop`, `zFloor`, `depth`, `through`/blind, optional drill point, TOP `handles` |
| `pocket` | Closed inner TOP contour whose floor is below the top face. | Complete closed `handles`, `bbox`, areas, islands, `zTop`, `zFloor`, `depth`, open sides |
| `slot` | Closed elongated inner contour with two parallel sides and rounded ends. | Pocket data plus center, length, width |
| `step` (ledge) | Boundary where the Z level changes. | Complete TOP boundary `handles`, shoulder/floor Z, `depth = zTop - zFloor`, inside/outside removal |
| `face` | Planar top face above the finished part top. | TOP `handles`, `zTop`, allowance |

Example structure (placeholder values):

```json
{
  "view": "TOP",
  "source": "views-01/TOP.dxf",
  "features": [
    {"id": "F1", "type": "face", "handles": ["<TOP handles>"], "zTop": "<stock top>", "zFloor": "<part top>"},
    {"id": "P1", "type": "pocket", "handles": ["<TOP closed contour>"], "zTop": "<part top>", "zFloor": "<measured floor Z>", "depth": "zTop - zFloor", "islands": []},
    {"id": "H1", "type": "hole", "handles": ["<TOP circle>"], "center": ["<x>", "<y>"], "diameter": "<measured>", "zTop": "<part top>", "zFloor": "<measured floor Z>", "depth": "zTop - zFloor", "through": false},
    {"id": "S1", "type": "step", "handles": ["<TOP boundary>"], "zTop": "<part top>", "zFloor": "<measured shoulder Z>", "depth": "zTop - zFloor"}
  ]
}
```

## Universal algorithm

1. **Read the source and map features.** For STEP/STP/STL use `cadcam_inspect_model` and build the XY feature map.
   For DXF/DWG/CNC inspect `contour_details` directly and classify its real contours. Do not ask the user to prepare
   sections or projection drawings.
2. **Select rules, cutting data and tools.** For each mapped feature class call `cadcam_machining_rules`, then
   `cadcam_select_tool` with measured dimensions, the material from the request or drawing and approved
   `toolMaterial`/profile data. Omit machine limits unless stated. Copy each selected tool with
   `cadcam_use_library_tool` and keep its returned project `T`. Do not present a tool-only project as a machining
   result.
3. **Compose one recipe.** Build ONE CAM Recipe v1 for the setup: stock from the default rule, model WCS, all
   operations from TOP-view handles, assigned `T` numbers, verified speeds/feeds/depths, defaults for
   safe/retract/entry and the mapped postprocessor. Do not create or present intermediate CNC files that are not
   needed.
4. **Validate, generate and verify automatically.** Call `cadcam_validate_cam` and `cadcam_generate_cam` with the
   same recipe and one check per operation in order, then `cadcam_verify_program` in a fresh directory. A completed
   postprocess is not a verified program. If verification reports a collision or an incomplete/failed verdict, fix the
   recipe and repeat. Do not report a colliding or unverified program as ready.
5. **Postprocess and report.** Postprocess the final project with the mapped postprocessor and extension. Report the
   produced files, defaults used, feature-map decisions, tool numbers and verification verdict. Ask nothing that this
   algorithm already decides.

## Examples

### STEP + iTNC without stated stock, tools or postprocessor

User request: "Подготовь обработку PRIMER.stp из алюминия ISO N для iTNC."

- Stock = bbox of `PRIMER.stp`, no allowance.
- Tools = candidates chosen by `cadcam_select_tool`.
- Postprocessor = `itnc530`, output `.h`.

```text
cadcam_agent_guide {}
cadcam_inspect_model {source: "PRIMER.stp", views: ["TOP"], outputDirectory: "PRIMER_views"}

cadcam_machining_rules {machine: "milling"}
cadcam_select_tool {machine: "milling", feature: "<feature>", strategy: "<allowed>", material: "ISO N", toolMaterial: "<approved>", diameterMm: "<measured>", depthMm: "<measured>", widthMm: "<measured>"}
cadcam_use_library_tool {kind: "milling", key: "<candidate>", fingerprint: "<fingerprint>", source: "PRIMER_views/TOP.dxf", output: "PRIMER_tools.cnc", number: 1}
cadcam_validate_cam {source: "PRIMER_tools.cnc", recipe: "<one complete v1 recipe>", checks: ["<one check per operation>"]}
cadcam_generate_cam {source: "PRIMER_tools.cnc", recipe: "<same recipe>", checks: ["<same checks>"], output: "PRIMER_machining.cnc"}
cadcam_verify_program {source: "PRIMER_machining.cnc", outputDirectory: "verification"}
cadcam_postprocess {source: "PRIMER_machining.cnc", postprocessor: "itnc530", output: "PRIMER_itnc.h", programName: "PRIMER"}
```

### DXF without a named controller

- Postprocessor = `fanuc`, output `.nc`.

```text
cadcam_agent_guide {}
cadcam_run_command {command: "minicad.inspect", options: {source: "part.dxf", geometry: true, json: true}}
cadcam_machining_rules {machine: "milling", feature: "<feature from TOP contours>"}
cadcam_select_tool {machine: "milling", feature: "<feature>", material: "<stated material>", toolMaterial: "<approved>"}
cadcam_generate_cam {source: "part.dxf", recipe: "<one complete v1 recipe>", checks: ["<one check per operation>"], output: "part.cnc"}
cadcam_verify_program {source: "part.cnc", outputDirectory: "verification"}
cadcam_postprocess {source: "part.cnc", postprocessor: "fanuc", output: "part.nc"}
```

### STEP + Sinumerik 840D

- Postprocessor = `sin840d`, output `.mpf`.

```text
cadcam_agent_guide {}
cadcam_inspect_model {source: "part.step", views: ["TOP"], outputDirectory: "part_views"}
cadcam_generate_cam {source: "part_tools.cnc", recipe: "<one complete v1 recipe>", checks: ["<one check per operation>"], output: "part_machining.cnc"}
cadcam_verify_program {source: "part_machining.cnc", outputDirectory: "verification"}
cadcam_postprocess {source: "part_machining.cnc", postprocessor: "sin840d", output: "part.mpf"}
```

## Completion criteria

A machining result is complete only when the project contains real operations and toolpaths,
`cadcam_validate_cam` succeeds, `cadcam_generate_cam` produced the project and `cadcam_verify_program` reports
`simulation.completion = complete` and `simulation.verdict = passed`. For a target controller without direct
verification, state that FANUC verification was used as a proxy and never hide an unresolved collision.

## Host tool approval

Applying these defaults removes **agent questions** in chat. VS Code may still display its own tool-approval prompt for
side-effecting tools; that UI is controlled by VS Code and the chat host, not by the extension. The extension does not
add a second recipe dialog.
