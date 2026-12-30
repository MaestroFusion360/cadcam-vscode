# Machining knowledge and tool library

This is an advisory, deterministic knowledge layer for language-model tools. It
does not generate process plans, infer setups, calculate toolpaths or replace
the MiniCAD/EGP APIs. The agent remains responsible for interpreting the drawing,
choosing the operations and confirming technological requirements.

## Feature rules

The built-in machining rules cover three
classes: `cutting` (sheet cutting), `milling` (2.5D prismatic machining) and
`turning` (axisymmetric machining). Each feature refers to preferred and
alternative strategies. A strategy contains the actual MiniCAD v1 recipe
`kind`, fixed mode fields, the native tool shapes, the dimensions required for
tool screening, conditional facts to verify, and guidance. Strategy IDs are
knowledge-catalog IDs, **not** native recipe kinds.

For example, a through round hole offers Drilling and internal Bore; a Pocket
is not offered. Adaptive round clearing requires an approved minimum feature diameter in the
cutting profile and a feasible helical entry. Contour is an option only if the inner material
has already been cleared. The catalog does not declare any universal numerical
diameter threshold for those decisions.

Open Pocket uses `kind: "pocket"` with the correct side of the open walls,
not a new operation. Adaptive Outside uses `kind: "adaptive"` with
`side: "outside"` and rectangular stock. Rest Milling and Finish Walls are
native Contour/Pocket modifiers, not separate features. Arrays are grouped or
repeated by the agent. Turning uses native `turn_*` kinds.

## Tool library

Open **CAD/CAM: Tool Library** (or **CAM → Tool Library** in the sidebar).
The panel uses VS Code-native controls arranged as searchable Milling and
Turning groups, a live preview of the actual milling-tool silhouette or
turning-insert outline with the red trace-point marker and zoom controls, and
geometry fields. Add, edit,
duplicate and remove saved tools from the header; changes are written to the
native library. MiniCAD validates every native geometry edit. The native
library format contains geometry, not local cutting data.

The panel calls existing `minicad cam library list/save/copy/delete` commands
internally. They are not registered as
separate commands in the Command Palette, sidebar or agent command catalog.
The panel does not open or modify SQLite directly.
By default it uses the MiniCAD CLI's per-user database; the inspected MiniCAD
0.9.41 archive documents `~/.minicad/tools.sqlite3`, separately from EGP's
default path. Set **CAD/CAM: Tool Library Database** (`cadcam.toolLibrary.database`)
to the absolute path of a compatible shared database if both programs are
configured to use that file. No database format or native API is changed.
Existing EGP resource commands remain available.

## Materials and cutting data

![Materials and cutting data with the ISO K / Carbide adaptive clearing rate](../resources/assets/cutting-data.png)

The selector reads cutting rates by workpiece material, cutting material and operation.
Open **CAM → Materials and cutting data**. Use the ISO filter to show all materials or
only ISO P, M, K, N or S; search remains a text filter within the visible rows.
The divider between the list and the form can be dragged, and double-clicking it
restores the default width. Select a row to edit it, or use **Add**. Choose both
materials and the operation. Only the parameters for that operation appear. Check
feed units and edit the source and the multiline conditions; their combined length
is limited to 512 characters for a stored record. The rate form has no approval
checkbox and the table has no status column: saved rows are available for agent
selection. Save the record.

Use **Workpiece materials** and **Cutting materials** to maintain designations and
add or remove them; the rate form only selects existing designations. Renaming a
material keeps related rates active. **Machining rules** lists features with their
preferred and alternative operations. The selected feature opens in the right
side form with three fields: the feature designation, the machine class
(`milling`, `turning`, `cutting`) and the primary operation. Use **Add** to
create a rule and **Remove** to delete the current one; Save and Cancel appear
only after a change. Existing alternative operations are preserved when the
machine class is unchanged, and new rules get a generated ID. Tool Library
manages geometry only.

The initial catalog uses the ISO 513 workpiece material groups: `ISO P` (steels),
`ISO M` (stainless steels), `ISO K` (cast irons), `ISO N` (non-ferrous metals)
and `ISO S` (heat-resistant alloys and titanium). Cutting materials are `HSS`,
`Carbide`, `Carbide · AlTiN` and `PCD`. Material names match after trimming,
Unicode normalization and uppercasing. There is no automatic grade substitution:
confirm that the group and the reference conditions match the actual grade.

The bundled catalog contains 332 starting profiles covering all 31 milling and
turning operations. Every ISO workpiece group has drilling, tapping, thread
milling and turning data; ISO N has aluminium milling data for HSS, solid
carbide and PCD; external and internal thread turning are also present. Rows
are pre-approved as starting values so tool selection works out of the box.
They are based on published manufacturer tables:

- milling: Sandvik CoroMill Dura 1-2xD solid-carbide data, Haas HTM coated-
  carbide data and LittleMachineShop HSS milling speeds; PCD uses the lower end
  of the Ingersoll aluminium range;
- drilling and countersinking: Sandvik CoroDrill 460 solid-carbide data and
  conventional HSS values;
- tapping and thread milling: Sandvik CoroTap 200/300 and CoroMill Plura;
- turning: the [LittleMachineShop turning table](https://littlemachineshop.com/pages/cutting-speeds)
  for the ISO P, M, K and N reference rows; face, finish, boring and grooving
  values are derived from those rows with conservative factors, while ISO S
  uses conservative superalloy starting values.

Values are normalized to ISO 513 groups and Ø10 reference tools. Each source
string names the original grade or regime, and derived rows say so. These are
starting points, not guarantees: verify the actual tool geometry, grade,
coating, workpiece hardness, machine rigidity, coolant and clamping before
production.

Tapping and thread-turning pitch is taken from the selection request
(`pitchMm`). The stored `feed` on a pitch-profile row is only an informational
reference pitch, so one material/cutting-material/operation row works for any
requested pitch; thread milling uses feed per tooth as usual.
`maxDrillDepthMm` is an absolute limit for the Ø10 reference tool, so scale and
verify it for other diameters and L/D ratios.

## Deterministic applicability

The selector checks three layers: feature prerequisites, native tool geometry,
and numerical rules against the approved workpiece/cutting-material/operation record. For
example, G81 needs a suitable drill and explicit confirmation that dwell and
pecking are not required. G83 requires pecking; G82 requires dwell and excludes
pecking. Both drilling depth and tool reach must pass. Bore must have enough
radial room for the approved minimum helix radius; this does not confirm the
whole entry path. Round Adaptive also requires an approved minimum hole
diameter. No universal diameter or depth/diameter ratio is assumed.

Use `confirmed` and `denied` for known true and known false facts respectively;
absence is unknown. A strategy may define `requires` (true) and `forbids` (false).
Each numerical `checks` entry has a unique ID, two operands, an operator
(`lt`, `lte`, `eq`, `gte`, `gt`), a reason, and a source.
Operands are non-negative constants or references such as
`{"field":"feature.depthMm"}` or `{"field":"tool.diameter","factor":2}`.
The vocabulary is restricted to supported feature dimensions, native milling
geometry, profile limits and `geometry.helixRoomMm`. There is no expression
evaluation. See the bundled catalog and `conditions.ts` for the precise
allowed fields. For example, an approved shop-specific limit can compare
`feature.depthMm` to `tool.diameter` multiplied by a documented factor.
Do not install illustrative numbers as cutting recommendations.

Discovery returns applicability and individual decisions (passed, rejected,
needs_input or deferred until a tool is known). Tool selection returns
rejection reasons, observed numerical operands, required missing data,
and ranked candidates. An omitted `strategy` evaluates all permitted
strategies in catalog order, with `recommended` present only for a fully
screened candidate. Rank by tool-type preference then `rank`
(`largestDiameter`, `smallestDiameter`, `largestReach`, or `libraryKey`), with
complete candidates always ahead of incomplete ones and stable key tie-breaks.
The ordering does not replace engineering optimization or generate a process
route: several preferred strategies can be necessary (roughing + finishing,
stepped holes, etc.).

## Storage and upgrades

The VSIX ships a ready-to-use [SQLite catalog](../technology/catalog.sqlite3).
For a clean installation, the first use copies it to catalog.sqlite3 in the
extension's VS Code profile storage. All project folders in that profile use
one editable catalog. Extension updates leave that file alone.

On first use after upgrading, an existing technology catalog in the active
workspace's .cadcam/scenarios.sqlite3 takes precedence over the bundled data.
The older global scenarios file is also checked. Only technology tables are
copied, including custom edits and deletions. The original files stay intact.
Other project databases are not merged. Project scenarios remain local.

For local development, `npm run build` packages the VSIX and then removes stale
technology databases: the profile `catalog.sqlite3` and legacy
`scenarios.sqlite3` copies (including SQLite sidecar files), workspace
`.cadcam/scenarios.sqlite3`, and other technology catalogs under the repository
`tmp` and `.vscode-test` folders. The next extension start copies the bundled
catalog afresh. Export or back up local edits before building; a catalog at a
custom `cadcam.technology.database` path is not removed.

In the Command Palette, use **Choose or copy materials and cutting database** and select **Save a copy of the catalog** to export to a new SQLite
file. On the other PC choose **Open SQLite catalog** in the same command and select
the copy. The extension records this absolute path in cadcam.technology.database.
Choose **Use VS Code profile catalog** to switch back. Tool geometry remains
in the independent MiniCAD/EGP database. For a custom VSIX distribution,
replace technology/catalog.sqlite3 with an exported technology-only catalog
before packaging. Check that the copy contains no private shop data.

## Agent workflow

1. Inspect the PDF and/or actual drawing using the existing PDF and
   `minicad.inspect` tools. Confirm scale, material, feature dimensions,
   tolerances, workholding, stock and WCS; select real complete DXF handles.
2. Call `cadcam_machining_rules` with `machine`, then with `machine` +
   `feature` and known facts. Inspect applicability and rejected/missing
   prerequisites; do not infer missing facts.
3. For milling/turning, call `cadcam_select_tool` with the same class and
   feature, optional strategy (omit for ranked strategy evaluation), known
   feature dimensions, `material`, `toolMaterial`, confirmed `flutes` for per-tooth feed, confirmed/denied prerequisites and machine limits. It returns matching native tool
   records, candidate parameters or explicit missing-data reasons.
   A `needs_input` result is not approval to guess. Ask for the missing fact
   or have the operator enter a verified profile. Only `candidate` means the
   screening and calculations passed; fixture/accessibility and full CAM
   validation remain necessary. Sheet cutting uses the machine's confirmed
   material/thickness, kerf and cutting feed, not rotary tool profiles.
4. Use `cadcam_use_library_tool` with the selected key, kind, geometry
   fingerprint, source and **new** DXF/CNC output. MiniCAD copies the full native
   record and returns its assigned project T; a library T can differ from the
   assigned project T. Chain output copies for several tools, and use the last
   project as the CAM source. No occupied T is automatically replaced.
5. Compose the normal CAM Recipe v1 using the assigned T and returned cutting
   parameters. Named recipe tool objects accept OperationCommon fields, **not**
   the complete native library tool definition. For turning use the saved insert
   number and orientation. Preserve safe entry/lead defaults unless a verified
   technological requirement calls for a change; explicitly specify geometry,
   depth, allowance, cut direction and safe/retract conditions. Do not copy
   illustrative example feeds as production data.
6. Run MiniCAD generation/validation and postprocess separately. Verify NC with
   EGP and review stock removal, limitations, and the actual program before any
   machining. The rule engine is not a simulation or a safety certification.

The language-model tool declarations and compact `drawing-cam` workflow
recommend this sequence. An external chat agent can still choose not to call
a tool; native commands and manual recipes remain backward-compatible.
