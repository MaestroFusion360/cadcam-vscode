# Machining knowledge and tool library

Deterministic machining rules, cutting data and tool selection for MiniCAD/EGP. The agent interprets drawings, defines setups and operations, and applies the documented defaults when the request does not specify them. The knowledge layer does not calculate toolpaths or independently generate process plans.

## Feature rules

Supported machine classes: `cutting` (sheet cutting), `milling` (2.5D prismatic machining), `turning` (axisymmetric machining).

Each feature defines preferred and alternative strategies. Each strategy specifies the native MiniCAD Recipe v1 `kind`, fixed mode fields, tool shapes, required dimensions, prerequisites and guidance. Strategy IDs are catalog identifiers, not recipe kinds.

- Through round hole: Drilling or internal Bore; Pocket is excluded.
- Round Adaptive: approved minimum feature diameter and feasible helical entry.
- Contour: inner material must already be cleared.
- Open Pocket: `kind: "pocket"`, with the appropriate side of the open walls.
- Adaptive Outside: `kind: "adaptive"`, `side: "outside"`, rectangular stock.
- Rest Milling and Finish Walls: native Contour/Pocket modifiers.
- Arrays: grouped or repeated by the agent.
- Turning: native `turn_*` kinds.

No universal diameter or depth-to-diameter thresholds are defined.

## Tool library

Open **CAD/CAM: Tool Library** or **CAM → Tool Library**. The panel provides searchable Milling and Turning groups, geometry fields, tool silhouettes and insert outlines with a red trace-point marker and zoom controls. Tools can be added, edited, duplicated and deleted.

MiniCAD validates native geometry edits. Optional milling fields:

- `z`: positive integer tooth count.
- `fz`: positive maximum feed per tooth, mm/tooth.

Empty fields are omitted without defaults. Unsupported fields produce a MiniCAD save error. Cutting data is stored separately.

Search supports names, exact values and comparisons for `T`, `D` or `Ø`, `R`, `FL`, `BL`, `L`, `W`, `Z`, `FZ`. Both decimal separators are accepted. `Ø10 FL>=20 Z4` selects Ø10 four-tooth tools with flute length ≥20 mm. `T1` excludes T10. For turning inserts, `W` is groove width, `R` is nose radius and `L` is insert length; `D` applies to drills. Comparisons use unrounded stored values.

The panel uses `minicad cam library list/save/copy/delete` internally without direct SQLite access. These commands are not separately exposed in the Command Palette, sidebar or agent catalog.

Default database: MiniCAD CLI per-user library (`~/.minicad/tools.sqlite3`), independent of the EGP default. Set `cadcam.toolLibrary.database` (**CAD/CAM: Tool Library Database**) to an absolute path for a compatible shared database. Both programs must use that path.

## Materials and cutting data

![Materials and cutting data](../resources/assets/cutting-data.png)

Open **CAM → Materials and cutting data**. Rates are indexed by workpiece material, cutting material and operation. The editor supports material/process filters, search and a resizable form; double-click the divider to reset its width.

Select a row or use **Add**. Specify both materials, operation, feed units, source and conditions (512 characters combined). New rates are drafts. Enable **Use for automatic tool selection** to approve a rate. Changing either material or the operation clears approval; editing numeric values preserves it. Search for **Draft** to find unapproved rates.

**Workpiece materials** and **Cutting materials** manage designations. Renaming preserves related rates. **Machining rules** manages ordered preferred and alternative operations per feature and process. At least one preferred operation is required. Switching processes selects a separate list; switching back before saving restores the original list. Each notes-field line is a separate note.

### Catalog

Workpiece groups (ISO 513): `ISO P` (steels), `ISO M` (stainless steels), `ISO K` (cast irons), `ISO N` (non-ferrous metals), `ISO S` (heat-resistant alloys and titanium).

Cutting materials: `HSS`, `Carbide`, `Carbide · AlTiN`, `PCD`.

Material matching uses trimming, Unicode normalization and uppercasing. No automatic grade substitution.

The bundled catalog contains 332 pre-approved starting profiles for 31 milling and turning operations. All ISO groups include drilling, tapping, thread milling and turning. ISO N includes aluminium milling with HSS, solid carbide and PCD. External and internal thread turning are included.

Sources:

- Milling: Sandvik CoroMill Dura 1–2xD, Haas HTM, LittleMachineShop HSS milling speeds, lower end of Ingersoll aluminium PCD range.
- Drilling and countersinking: Sandvik CoroDrill 460 and conventional HSS values.
- Tapping and thread milling: Sandvik CoroTap 200/300 and CoroMill Plura.
- Turning: [LittleMachineShop turning table](https://littlemachineshop.com/pages/cutting-speeds) for ISO P/M/K/N; face, finish, boring and grooving use conservative derived factors. ISO S uses conservative superalloy starting values.

Profiles are normalized to ISO 513 groups and Ø10 reference tools. Source fields identify reference grades, regimes and derived values. Verify actual geometry, grade, coating, hardness, rigidity, coolant and clamping before production.

### Cutting parameter calculation

- Tapping and thread turning use request `pitchMm`; stored `feed` is an informational reference pitch.
- Thread milling uses feed per tooth.
- Per-tooth profiles use tool `z`, or confirmed request `flutes` for a specific `toolKey` if `z` is absent.
- Effective feed per tooth is the minimum of profile feed and optional `tool.fz`. Feed per revolution is effective feed per tooth multiplied by tooth count.
- Candidates report `z`, `fz`, `fzSource` (`tool` if its ceiling is lower, otherwise `profile`).
- `maxDrillDepthMm` is an absolute limit for the Ø10 reference tool; scale and verify for other diameters and L/D ratios.
- Candidate `limits` identifies applied machine limits: `maxRpm`, `maxFeedMmMin`, or both. An empty array indicates neither limit reduced the requested integer speed.

## Deterministic applicability

The selector reads rules and approved rates from one SQLite snapshot and checks feature prerequisites, native tool geometry and numerical profile conditions.

- G81: suitable drill, no dwell or pecking.
- G82: dwell required, pecking excluded.
- G83: pecking required.
- Drilling: depth and tool reach must pass.
- Bore: sufficient radial room for the approved minimum helix radius; the full entry path is not validated by this check.
- Round Adaptive: approved minimum hole diameter.

`confirmed` and `denied` represent known true and false facts. Omitted facts are unknown. Strategies define `requires` and `forbids`.

Each numerical `checks` entry contains a unique ID, two operands, operator (`lt`, `lte`, `eq`, `gte`, `gt`), reason and source. Operands are non-negative constants or field references, optionally scaled by a factor, e.g. `{"field":"feature.depthMm"}` or `{"field":"tool.diameter","factor":2}`. Supported fields are feature dimensions, native milling geometry, profile limits and `geometry.helixRoomMm`. See `conditions.ts` and the bundled catalog for the allowed fields. Expressions are not evaluated.

Discovery reports applicability and individual decisions: passed, rejected, needs_input or deferred until tool selection. Selection returns rejection reasons, numerical operands, missing data and ranked candidates.

Omitting `strategy` evaluates permitted strategies in catalog order. `recommended` is returned only for a fully screened candidate. Ranking uses tool-type preference, then `rank` (`largestDiameter`, `smallestDiameter`, `largestReach`, `libraryKey`), with complete candidates first and stable key tie-breaks. Ranking does not define an optimized process route; multiple preferred strategies may be required.

## Storage

The VSIX includes [technology/catalog.sqlite3](../technology/catalog.sqlite3). On first use, the catalog is copied to `catalog.sqlite3` in VS Code profile storage and shared by all project folders in that profile.

Technology data, workspace `.cadcam/scenarios.sqlite3` and native MiniCAD/EGP tool geometry are independent. Extension installation, updates and local builds preserve existing databases. The browser development editor creates its catalog only if absent.

Unsupported catalog schemas are reported with the file path. Rename the incompatible file and reopen the editor to initialize a default catalog, or select a compatible catalog. No automatic migration is performed.

Command Palette: **Choose or copy materials and cutting database**.

- **Save a copy of the catalog**: export to a new SQLite file.
- **Open SQLite catalog**: select an existing catalog; its absolute path is stored in `cadcam.technology.database`.
- **Use VS Code profile catalog**: restore the profile catalog.

For custom VSIX packaging, replace `technology/catalog.sqlite3` with an exported technology-only catalog without private shop data.

## Agent workflow

The universal agent algorithm, defaults and complete examples live in [agent-guide.md](agent-guide.md) and in the
runtime guide (`cadcam_agent_guide`, `workflow: "drawing-cam"` and MCP resources `cadcam://guide`,
`cadcam://instructions`, `cadcam://examples`). This section is the engineering summary; the guide is normative for
agent behavior.

### Defaults applied without asking

- **Stock:** if the user did not specify it, use the axis-aligned bounding box of the finished part in model coordinates
  with no machining allowance: `[xmin, xmax, ymin, ymax, zmin, zmax]`.
- **Workholding:** assume clamping from below or outside; do not ask about a vise, clamps or fixtures.
- **Tools:** if the user did not specify them, the agent selects verified candidates with `cadcam_select_tool` from
  measured geometry, material and approved profiles. Do not ask which tool to use.
- **Machine limits:** omit `maxRpm` and `maxFeedMmMin` unless the user stated them. The selector then uses approved
  profile values without machine-limit clamping. Do not ask for maximum rpm or feed.
- **Postprocessor:** default `fanuc`; iTNC/iTNC 530 → `itnc530` (`.h`); Sinumerik 840D/840D sl → `sin840d` (`.mpf`);
  AMADA laser → `amada_laser` (`.nc`). `Saved Setup` only on explicit request.
- **Confirmations:** do not ask the user to confirm the plan, stock, tools, cutting data, postprocessor or each
  operation. Compose one recipe and run validation, generation, verification and postprocessing in the same turn. Ask
  at most one consolidated question only if neither the request nor the files determine the material or a geometry fact.

### STEP feature map on XY

Call `cadcam_agent_guide` first, then `cadcam_inspect_model`. For STEP/STP use the
[B-Rep height map](afr.md) to relate XY contours and Z levels. Request `TOP` in a new directory for the
handle groups. Use extra sections for unresolved geometry. STL lacks B-Rep data.

- **holes** — circle center, diameter, `zTop`, `zFloor`, depth, through/blind and TOP handles;
- **pockets and slots** — complete closed TOP contour handles, bbox, islands/open sides, floor Z and depth;
- **steps (ledges)** — TOP boundary handles, shoulder/floor Z and depth;
- **faces** — TOP handles, top Z and allowance.

Measure every Z level from FRONT/RIGHT or section views or model face Z values; never infer depth from one XY
projection. All CAM `select.handles` values must reference the TOP DXF. Do not ask the user to draw sections. Export
more sections or inspect the model topology when a level remains unresolved.

### Steps

1. Inspect PDF/DXF using PDF and `minicad.inspect` tools. For STEP models, use the XY feature-map procedure above. Each
   DXF has its own handle namespace. Check scale, material, dimensions and tolerances when they are stated; projections
   alone cannot establish them.
2. Discover rules with `cadcam_machining_rules` using `machine`, then `machine`, `feature` and known facts. Draft
   operations with `cadcam_plan_operations` when useful, e.g.
   `{"machine":"milling","features":[{"id":"face","feature":"planar_face"},{"id":"holes","feature":"through_hole","after":["face"]}]}`.
   For coverage, pass the entire view's `contour_details` as `contours` and complete handle groups as feature `handles`.
   Resolve open and unassigned contours. Coverage applies only to the supplied draft.
3. Discover catalog keys with `cadcam_list_materials`, `cadcam_get_cutting_profiles` and `cadcam_list_library_tools`.
   Call `cadcam_select_tool` with machine, feature, optional strategy, dimensions, `material`, `toolMaterial` and
   confirmed/denied facts. Machine limits are optional; omit them when unstated. Supply missing `flutes` only for a
   specific `toolKey`. Results are compact by default; use `details:true` for full records. `needs_input` means obtain
   missing geometry facts or approved profiles, not ask the user for machine limits. Only `candidate` indicates
   successful screening and calculation. Sheet cutting uses confirmed material/thickness, kerf and cutting feed instead
   of rotary tool profiles.
4. Copy the selected tool with `cadcam_use_library_tool`, providing key, kind, geometry fingerprint, source and a new
   DXF/CNC output. MiniCAD copies the complete native record and returns the assigned project T, which may differ from
   the library T. Occupied T values are not automatically replaced. Chain output copies for multiple tools and use the
   final project as CAM source. Never present a geometry-plus-tools project as a machining result.
5. Compose ONE CAM Recipe v1 with assigned T and returned cutting parameters. Named recipe tool objects accept
   OperationCommon fields, not complete native tool records. For turning, use the saved insert number and orientation.
   Specify geometry, depth, allowance, cut direction and safe/retract conditions. Preserve safe entry/lead defaults
   unless verified requirements dictate otherwise. Apply the default stock, tools and postprocessor rules above.
6. Call `cadcam_validate_cam` with `source`, `recipe` and `checks`, then `cadcam_generate_cam` with the same checks and
   output; generation repeats validation. Provide one check per operation in recipe order, outside the native recipe.
   For each rotary tool, repeat the exact selection input, including machine, feature, strategy, material, toolMaterial,
   toolKey, dimensions, limits when stated and confirmed facts, plus fingerprint. For sheet cutting, provide strategy
   and confirmed prerequisites. Resolve every rejection. Do this in the same run — do not ask for per-step approval.
7. Call `cadcam_verify_program` with the generated CNC project and a fresh `outputDirectory`. Verification runs FANUC
   postprocessing and the EGP simulation preset. Require a completed passing verdict. Review stock removal, limitations
   and the actual NC program. Report unresolved features and setup assumptions even on success. Only then call
   `cadcam_postprocess` with the mapped postprocessor: `fanuc` (default, `.nc`), `itnc530` (`.h`), `sin840d` (`.mpf`) or
   `amada_laser` (`.nc`).

Tool screening does not validate fixtures, full accessibility or machining safety. Native CLI run and manual recipe editing do not enforce the agent validation workflow.

## Standalone CLI

Remove the `cadcam_` prefix and replace underscores with hyphens, e.g. `node out/cli.js plan-operations -` with JSON on stdin.

Environment variables:

- `CADCAM_TECHNOLOGY_DATABASE`: technology catalog path.
- `CADCAM_TOOL_LIBRARY_DATABASE`: native tool library path.

Without these variables, the CLI uses the bundled technology catalog and MiniCAD's default tool library.
