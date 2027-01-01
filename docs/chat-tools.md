# Tools in Chat

See the [universal agent guide, defaults and examples](agent-guide.md) and [model inspection, planning and mandatory CAM checks](machining-knowledge.md#agent-workflow) before generating CAM.

CAD/CAM Tools integrates with VS Code through the **Language Model Tools API** (`contributes.languageModelTools`). The optional [local MCP server](../README.md#connect-an-mcp-client) forwards calls to this API. The agent has 23 tools; the remaining extension functionality is exposed through the command catalog and `#cadcamRunCommand` (see "Command Palette and chat tools" below).

## Agent instructions and examples

The universal machining instructions are available to the agent from one source in both integrations:

- **Language Model Tools:** call `cadcam_agent_guide` (`#cadcamAgentGuide`) for JSON, or pass `format: "markdown"` for readable text. `cadcam_list_commands` with `workflow: "drawing-cam"` also includes the guide.
- **MCP:** call the forwarded `cadcam_agent_guide` tool, or read resources `cadcam://guide`, `cadcam://instructions` and `cadcam://examples` with the MCP resource API.

The guide defines the defaults that are applied without asking: stock is the finished-part bounding box with no allowance when unstated; workholding is assumed clamped from below/outside; the agent chooses tools from verified candidates; `maxRpm`/`maxFeedMmMin` are omitted unless the user stated them; and postprocessing is `fanuc` by default, `itnc530` for iTNC, `sin840d` for Sinumerik 840D and `amada_laser` for AMADA laser. For STEP models the agent builds an XY feature map of holes, pockets, slots and steps with measured depths and uses TOP-view handles for CAM. One complete recipe is then validated, generated, verified and postprocessed in the same run without asking the user to confirm each step. VS Code may still show its own host tool-approval UI for side-effecting calls; the extension does not add a second recipe dialog.

## Enabling the tools in VS Code Chat

1. Open a trusted workspace folder (`isWorkspaceTrusted`). Tools are disabled in untrusted workspaces.
2. Install the latest VSIX and reload the VS Code window (**Developer: Reload Window**). An older installed VSIX does not contain the current tools.
3. Configure the application paths if needed:
   - `cadcam.minicad.cliPath` — MiniCAD CLI (required for Apply, DXF projections, CAM, postprocessing, native commands and DXF inspection after PDF conversion);
   - `cadcam.egp.cliPath` — Easy G-Code Plot CLI (required for G-code analysis);
   - `cadcam.minicad.guiPath` / `cadcam.egp.guiPath` — optional desktop applications.
   Drawing Editor drawings, PDF inspection and templates do not require MiniCAD or EGP; PDF-to-DXF conversion calls `MiniCAD inspect` by default.
4. Open **Chat**, switch to **Agent** mode and open the **Tools** picker. Search for `cadcam` and enable all 23 tools whose names start with `cadcam_` (`cadcamCreateDrawing`, `cadcamCreate3DModel`, `cadcamListCommands`, and so on). There is no **CAD/CAM Tools** group in the Tools picker: `contributes.languageModelToolSets` requires the proposed `contribLanguageModelToolSets` API, which normal VS Code does not enable for third-party extensions. This extension therefore declares tools individually.
5. Type `#cadcam` in the input to see the available tools. You can also use plain language: the model selects a tool from its `modelDescription`. Explicit `#cadcamCreateDrawing`, `#cadcamCreate3DModel`, `#cadcamGenerateCam`, `#cadcamPostprocess` and the other names remove routing ambiguity.

The extension does not control the chat provider and cannot force a model to call a tool. The chat agent must use VS Code language model tools and forward the extension tools to the model. Some third-party agents that use their own protocol do not see extension tools.

**If no `cadcam` tools appear:** an earlier 0.4.9 manifest build with `languageModelToolSets` produced the VS Code log message `CANNOT register language model tools because the 'contribLanguageModelToolSets' API proposal is not enabled` and hid the tools through a generated hidden tool set. That contribution was removed from the current 0.4.9 manifest. Make sure the installed build contains 23 `languageModelTools` entries and no `languageModelToolSets`, reload the window after installation, open a trusted workspace, and check the **Tools** list again. The VS Code log (**View → Output → Window**, or `renderer.log`) must not contain the `CANNOT register language model tools` message.

## Confirmation dialogs and the full recipe

Side-effecting tools (`cadcam_create_drawing`, `cadcam_run_command`, `cadcam_create_3d_model`, `cadcam_inspect_model`, `cadcam_validate_cam`, `cadcam_verify_program`, `cadcam_generate_cam`, `cadcam_postprocess`, `cadcam_use_library_tool`, `cadcam_convert_pdf_to_dxf`) return compact `confirmationMessages` from `prepareInvocation`. VS Code displays its own confirmation UI: inline in Chat where the host supports it, or a standard confirmation dialog for direct `vscode.lm.invokeTool` calls. The message contains a short operation summary (command, output path), **not** the JSON recipe or executable arguments. The extension no longer opens its own modal dialog with the full recipe. PDF-to-DXF conversion reports that an existing output will be replaced; overwriting is not forbidden.

The full recipe is still the tool's input and remains in the VS Code tool-call details (the parameters block rendered by VS Code). The extension cannot hide, collapse, or expand that block: the stable Language Model Tools API has no parameter-visibility field. Fields such as `presentation` exist only under the proposed `chatParticipantPrivate` API and are not used here. Likewise, the confirmation button labels (`Allow Once` / `Skip` in VS Code 1.151) and the inline/compact layout are controlled by VS Code; the extension cannot rename them to `Accept` / `Cancel`.

Read-only tools (`cadcam_agent_guide`, `cadcam_list_commands`, `cadcam_inspect_pdf`, `cadcam_list_templates`, `cadcam_get_template`, `cadcam_expand_template`, `cadcam_analyze_editor`, `cadcam_machining_rules`, `cadcam_select_tool`, `cadcam_list_materials`, `cadcam_get_cutting_profiles`, `cadcam_list_library_tools`, `cadcam_plan_operations`) do not return extension confirmation messages. For side-effecting tools, confirmation is the extension's safety policy and is kept. Repeated prompts can be controlled through VS Code's own tool approval and auto-approval settings; a chat agent host may also show its own permission prompt before calling the tool, which the extension cannot suppress. Direct `vscode.lm.invokeTool` calls without a chat context use VS Code's standard confirmation dialog unless the caller/host has already approved them.

## Complete tool list

| Prompt reference | Tool ID | Purpose | Supported parameters |
| --- | --- | --- | --- |
| `#cadcamCreateDrawing` | `cadcam_create_drawing` | Create an editable 2D DXF drawing in Drawing Editor | `actions` — required action array; `output` — required new `.dxf` path; `workspaceFolder`; `previewSteps` (default `true`) |
| `#cadcamCreate3DModel` | `cadcam_create_3d_model` | Create a STEP/STP/STL model from an inline scene recipe | `scene` — required scene recipe v1 object; `output` — required `.step`/`.stp`/`.stl` path; `workspaceFolder`; `previewSteps`; `openPreview` |
| `#cadcamAgentGuide` | `cadcam_agent_guide` | Universal machining algorithm, defaults, XY feature map and examples; MCP mirror resources are `cadcam://guide`, `cadcam://instructions`, `cadcam://examples` | Optional `format`: `json` (default) or `markdown` |
| `#cadcamListCommands` | `cadcam_list_commands` | Return the command catalog, exact schemas or a recipe contract | `workflow`: `drawing-cam` only; `query`; `commandIds` (up to 16); `recipeFormat`: `cadRecipe` / `camRecipe` / `sceneRecipe`; `app`: `minicad` / `egp`; `subcommand`; `workspaceFolder` |
| `#cadcamRunCommand` | `cadcam_run_command` | Run a catalog command, preset or native MiniCAD/EGP command | `command` — required ID; `preset`; `recipe` — inline CAD recipe v1 for `createDrawing`/`applyCadRecipe`; `inputs`; `outputs`; `parameters`; `cwd`; `outputDirectory`; `workspaceFolder`; `args`; `subcommand`; `positionals`; `options`; `openPreview`; `previewSteps` |
| `#cadcamAnalyzeEditor` | `cadcam_analyze_editor` | Analyze the active NC editor with EGP | No parameters; uses the active NC/G-code editor |
| `#cadcamInspectPdf` | `cadcam_inspect_pdf` | Read text and vector geometry from a PDF page | `file` (workspace-relative or absolute); `page` (one-based; default 1) |
| `#cadcamConvertPdfToDxf` | `cadcam_convert_pdf_to_dxf` | Convert a vector PDF page to DXF and inspect it with MiniCAD | Required `output` (`.dxf`) and `scale`; optional `file`; `page`; `inspectInMiniCAD` (default `true`) |
| `#cadcamGenerateCam` | `cadcam_generate_cam` | Generate CAM operations and a CNC project from an existing drawing and an inline CAM recipe | Required `source` (`.dxf`/`.dwg`/`.cnc`), CAM `recipe` v1, per-operation `checks` and `output` (`.cnc`/`.dxf`); optional `workspaceFolder`; `openPreview` |
| `#cadcamPostprocess` | `cadcam_postprocess` | Postprocess an existing MiniCAD CNC project | Required `.cnc` `source` and `output`; optional `postprocessor`: `fanuc` (default), `itnc530` for iTNC, `sin840d` for Sinumerik 840D, `amada_laser`, or `Saved Setup` only on explicit request; `programName`; `workspaceFolder`; `openPreview` |
| `#cadcamListTemplates` | `cadcam_list_templates` | Find packaged parameterized templates | `query`; `tags`; `category`: `cad` / `scene` / `cam` |
| `#cadcamGetTemplate` | `cadcam_get_template` | Read a template's parameter schema, constraints and notes | Required `id` |
| `#cadcamExpandTemplate` | `cadcam_expand_template` | Expand parameters into a v1 recipe with local validation (no MiniCAD run or file writes) | Required `id`; `values` — object with `number` / `boolean` / `string` values |

### `#cadcamCreateDrawing` action fields

All lengths are in millimetres and all angles are in degrees. Actions run in order in the editable Drawing Editor.

| `op` | Required fields | Optional fields |
| --- | --- | --- |
| `layer` | `name` | `color` (1–255), `visible`, `locked` |
| `rectangle` | `start`, `end` | `layer` |
| `circle` | `center`, `radius` | `layer` |
| `line`, `centerline` | `start`, `end` | `layer` |
| `arc` | `center`, `radius`, `start_angle`, `sweep` | `layer` |
| `lwpolyline` | `vertices` (`[[x,y],...]`) | `closed` (default `false`), `layer`; an optional third vertex value is the segment bulge |
| `hatch` | — (use `select`/`point` for targeted regions) | `select` with `types`/`layers`, `point`, `pattern` (default `gost_metal`), `scale`, `angle`, `solid`, `layer` |
| `dimension` | `kind`, `location`; `points` (2 points) for `horizontal`/`vertical`/`aligned`; `points` (3 points) for `angular`; `select` for `radius`/`diameter` | `symbol` (`□`, `%%c`, `R`), `fit`, `tolerance`, `height`, `arrow_size`, `placement` (`auto`/`inside`/`outside`), `show_fit`, `source_index`, `layer` |

A tolerance is set either by `fit` (for example `H7` or `h12`; the Drawing Editor calculates deviations using GOST 25346/25347 for sizes up to 500 mm) or by a `tolerance` object: `{ "format": "symmetric" | "deviations" | "limits", "upper": number, "lower": number }`. For new geometry a radial dimension selects exactly one circle or arc through `select`; do not invent `handles`. Dimensions are native `DIMENSION` entities, not drawn text.

Minimal example (100 mm square with a Ø50 H7 hole):

```json
{
  "actions": [
    { "op": "rectangle", "start": [0, 0], "end": [100, 100] },
    { "op": "circle", "center": [50, 50], "radius": 25 },
    {
      "op": "dimension",
      "kind": "horizontal",
      "points": [[0, 0], [100, 0]],
      "location": [50, -15]
    },
    {
      "op": "dimension",
      "kind": "diameter",
      "select": { "types": ["CIRCLE"] },
      "location": [85, 75],
      "fit": "H7"
    }
  ],
  "output": "square-h7.dxf"
}
```

For a longitudinal section use `centerline` and `hatch` with a layer selection and a point inside each region; dimension diameters on a section with a vertical linear dimension using `symbol: "%%c"` and `fit`.

## Example requests

```text
#cadcamCreateDrawing Draw a 100 mm square with a Ø50 H7 hole and dimensions.

#cadcamCreateDrawing Create a longitudinal section of a bushing Ø40 h12, Ø20 H12, 50 mm long, with hatching.

#cadcamCreate3DModel Create a 100×100×100 mm cube.

#cadcamListCommands Show the available CAM commands.

#cadcamGenerateCam Machine plate.dxf with the confirmed CAM recipe and save plate.cnc.

#cadcamPostprocess Export a Fanuc program from plate.cnc.

#cadcamInspectPdf Read page 1 of drawing.pdf.

#cadcamConvertPdfToDxf Convert page 1 of drawing.pdf to drawing.dxf at scale 1:1.

#cadcamListTemplates Find a plate template with a hole grid.

#cadcamRunCommand Generate dimensions for plate.dxf with fit H7.
```

The same requests can be written as plain language without `#`: "Draw a 100 mm square with a Ø50 H7 hole", "Create a 100×100×100 mm cube", "Show the available CAM commands". If the model chooses the wrong route, name the tool explicitly.

## Routing

| Task | Tool | What actually runs |
| --- | --- | --- |
| New 2D drawing with geometry, dimensions, tolerances and hatching | `#cadcamCreateDrawing` | Editable Drawing Editor applies actions in order and saves the DXF to a new file. Dimensions use the GOST stroke font (default `GOST_AU.shx`). |
| Native MiniCAD CAD recipe | `#cadcamRunCommand` with `command: "createDrawing"` or `"applyCadRecipe"` | MiniCAD CLI with an inline `recipe` v1 or a file in `inputs.recipe`. This is not Drawing Editor. |
| New 3D model (box, solid, holes, booleans) | `#cadcamCreate3DModel` | OCCT WASM evaluates the inline scene recipe and writes `.step`/`.stp`/`.stl`. For a parameterized model use `#cadcamListTemplates` → `#cadcamGetTemplate` → `#cadcamExpandTemplate` and pass the scene recipe as `scene`. |
| CAM from an existing drawing | `#cadcamListCommands` with `workflow: "drawing-cam"` → inspection → `#cadcamGenerateCam` → `#cadcamPostprocess` | Returns the compact workflow: inspect geometry and handles, query machining rules, select and copy library tools, then generate CAM and postprocess. |
| Postprocess a ready `.cnc` project | `#cadcamPostprocess` | MiniCAD `cam postprocess` with the selected postprocessor (FANUC, SINUMERIK 840D, HEIDENHAIN iTNC 530, AMADA). |
| Analyze the open NC program | `#cadcamAnalyzeEditor` | EGP `analyze` on the active editor text, including unsaved edits. |
| Analyze a saved NC program | `#cadcamRunCommand` with `command: "analyzeGCode"` | EGP `analyze` on a file with a JSON report. |
| PDF | `#cadcamInspectPdf`, `#cadcamConvertPdfToDxf` | Local page inspection; DXF conversion with `MiniCAD inspect` by default. |
| Templates | `#cadcamListTemplates`, `#cadcamGetTemplate`, `#cadcamExpandTemplate` | Search, read the parameter schema and expand locally into a v1 recipe. Pass the recipe to `#cadcamGenerateCam` / `#cadcamCreate3DModel` or `#cadcamRunCommand`. |

## Command Palette and chat tools

The Command Palette entries are the VS Code command contract, not individual agent tools:

- **48** are executable by the agent through `#cadcamRunCommand` (catalog operations, presets and native MiniCAD/EGP command IDs);
- **`cadcam.analyzeEditor`** has the dedicated `#cadcamAnalyzeEditor` tool;
- UI-only commands (including the graphical tool library) are not engineering agent tools: `openResult`, `engineeringResources`, `configureApplications`, `openSettings`, `addScenario`, `refreshScenarios`, `editScenario`, `repeatHistory`, `clearHistory`, `clearScenarios`, `deleteScenario`.

`#cadcamListCommands` only describes commands and schemas. Execution goes through `#cadcamRunCommand` or one of the dedicated tools. `#cadcamCreate3DModel` uses the bundled OCCT worker. `#cadcamGenerateCam` and `#cadcamPostprocess` use MiniCAD.

## Machining knowledge tools

- `#cadcamMachiningRules` — list machining classes, feature IDs and applicable strategies.
- `#cadcamSelectTool` — filter actual library tools and compute cutting parameters using stored material/strategy data.
- `#cadcamUseLibraryTool` — copy selected native geometry into a new project and obtain its T.

Use these before CAM generation. See [Machining knowledge](machining-knowledge.md) for the required facts, units, library UI and missing-data behavior.

## Verification and limitations

Before the technology tools were added, an isolated VS Code 1.151.1 Extension Host ran real invocations of the original 12 tools through `vscode.lm.invokeTool` with the actual MiniCAD CLI and EGP CLI. Verified results include:

- a 100 mm square with a Ø50 H7 hole created in Drawing Editor: dimensions 100/100/Ø50 H7, font `GOST_AU.shx`, H7 deviations `+0.025/0`;
- a longitudinal bushing section Ø40 h12 / Ø20 H12 / 50 mm: two `gost_metal` hatches, a `DASHDOT` centreline, h12 deviations `−0.25/0` and H12 deviations `+0.21/0`;
- a 100×100×100 mm cube: real STEP output, with a measured volume of about 1,000,000 mm³;
- the "show CAM commands" request returned CAM commands including `postprocess`;
- CAM generation and FANUC postprocessing, analysis of an open and a saved NC program, PDF inspection and conversion, and all three template tools.

The detailed protocol with timings, paths and fixed defects is in the [verification report](chat-tools-verification.md).

**Not verified automatically:** independent tool selection by a specific language model in a real Agent chat and the `#` autocomplete UI. The isolated host had no authenticated chat model (`vscode.lm.selectChatModels()` returned an empty list), so those two scenarios must be checked in your signed-in VS Code Chat. The extension can guarantee tool registration and metadata, but it cannot force a particular agent to call a tool. Instructions for a manual chat check are in the report.

## MCP server and integration tests

[Connect an MCP client](../README.md#connect-an-mcp-client). The server binds to `127.0.0.1` and accepts Streamable HTTP on `/mcp`. It checks the exact Host header and rejects requests with an Origin header. Local processes can access the server without authentication.

MCP runs in the VS Code extension host. It filters `vscode.lm.tools` by this extension's manifest and forwards requests through `vscode.lm.invokeTool`, including cancellation. It also exposes the shared agent instructions as MCP resources: `cadcam://guide` (complete JSON), `cadcam://instructions` (Markdown) and `cadcam://examples` (JSON), listed through `resources/list` and read through `resources/read`. The server starts by default and is controlled by the window-scoped setting `cadcam.mcp.enabled` (default `true`); changing it starts or stops the server without reloading the window. Add or remove tools in the normal VS Code registration and manifest, then reload the window. MCP discovery uses short tool descriptions and omits parameter descriptions. The server validates calls against the full VS Code schemas. Use `cadcam_list_commands` for detailed command and recipe contracts. Check **Output → CAD/CAM** or run **CAD/CAM: Show MCP server** for the actual URL and workspace project of the current window. The MCP adapter does not log arguments.

Each window has its own server. Port `42729` is the default for the first window that binds it; when it is already in use, another window selects a different loopback port. A client pinned to `http://127.0.0.1:42729/mcp` therefore reaches the first window. To connect to another window, read its actual URL with **CAD/CAM: Show MCP server** in that window and use it in the client configuration. The MCP server has no token or credential authentication; it rejects requests with an Origin header and requires the exact Host header.

To reproduce the real integrations, set `CADCAM_VSCODE_EXECUTABLE`, `CADCAM_REAL_MINICAD` and `CADCAM_REAL_EGP` to the corresponding executables. Use a developer checkout with dependencies installed. In PowerShell run

```powershell
npm run compile
$env:CADCAM_TEST_MCP = '0'
npm run test:lm-real
$env:CADCAM_TEST_MCP = '1'
npm run test:lm-real
$env:CADCAM_CODEX_EXE = 'C:\path\to\openai.chatgpt-extension\bin\windows-x86_64\codex.exe'
npm run test:lm-real
```

The three passes use direct VS Code calls, the official MCP SDK client, and the Codex app-server protocol respectively. The last pass requires a build that supports `mcpServerStatus/list` and `mcpServer/tool/call`. It uses a temporary Codex home and an ephemeral thread. It does not drive the Codex chat UI. The VS Code test runner uses an isolated profile with tool approvals enabled for the test. Each run prints the temporary workspace containing `lm-verify.jsonl`, drawings, CAM projects, NC programs and verification results. Do not run these tests against a production workspace.
