# CAD/CAM agent discovery

See the [universal agent guide, defaults and examples](agent-guide.md) and [model inspection, planning and mandatory CAM checks](machining-knowledge.md#agent-workflow) before generating CAM. The same instructions are exposed to agents through the Language Model Tool `cadcam_agent_guide`, the `workflow: "drawing-cam"` catalog response and MCP resources `cadcam://guide`, `cadcam://instructions` and `cadcam://examples`.

## What the agent can discover

The catalog includes 26 native MiniCAD commands and 8 native EGP commands. The MiniCAD tool-library CLI actions (`minicad.cam.library.*`) are internal to the **Tool Library** panel and are not listed as separate commands. VS Code displays localized descriptions. Use the original command IDs, argument names and option values in requests. Native command searches accept English descriptions even when VS Code displays Russian text.

The extension uses VS Code's `contributes.languageModelTools` API; it does not implement its own chat agent or inject a system message into arbitrary chat sessions. See the [VS Code Language Model Tool API](https://code.visualstudio.com/api/extension-guides/ai/tools) and [contribution point reference](https://code.visualstudio.com/api/references/contribution-points#contributes.languageModelTools).

The manifest (`package.json`, `contributes.languageModelTools`) declares 23 tool IDs, prompt-reference names, tags, `modelDescription`, `inputSchema`, `canBeReferencedInPrompt: true` and `when: isWorkspaceTrusted`. The corresponding model descriptions resolve from `package.nls.json` / `package.nls.ru.json`. These descriptions and schemas are the information VS Code exposes to an agent for tool discovery; tool results are available only after invocation. Whether an individual chat provider forwards every tool or selects a subset is not controlled by this extension.

`languageModelToolSets` is deliberately **not** contributed. That contribution point requires the proposed `contribLanguageModelToolSets` API. VS Code 1.151 logs `Extension 'MaestroFusion360.cadcam-vscode' CANNOT register language model tools because the 'contribLanguageModelToolSets' API proposal is not enabled` and the language-model tool handler wraps tools of an extension that declares tool sets in a hidden tool set, so they disappear from the Tools picker. Tools are therefore enabled individually in the Chat Tools picker (`cadcam*`). JSON Schema keyword values in `inputSchema` also use object schemas (`{}` and `{"not": {}}`) instead of booleans because VS Code's `vscode://schemas/toolsParameters` meta-schema types `additionalProperties` as an object.

| Tool ID | Prompt reference | Input schema summary |
| --- | --- | --- |
| `cadcam_create_drawing` | `#cadcamCreateDrawing` | Required ordered inline Drawing Editor `actions` and new DXF `output`; optional `previewSteps` (default true) and `workspaceFolder` |
| `cadcam_create_3d_model` | `#cadcamCreate3DModel` | Required inline 3D `scene` recipe v1 and `output` (`.step`/`.stp`/`.stl`); optional `previewSteps`, `openPreview`, `workspaceFolder` |
| `cadcam_list_commands` | `#cadcamListCommands` | Optional `workflow` (`drawing-cam`), `query`, `commandIds` (up to 16), `recipeFormat` (`cadRecipe`/`camRecipe`/`sceneRecipe`); legacy `app` / `subcommand`; `workspaceFolder` |
| `cadcam_run_command` | `#cadcamRunCommand` | Required `command`; optional `preset`, inline CAD `recipe` (only `createDrawing`/`applyCadRecipe`), `inputs`, `outputs`, `parameters`, `cwd`, `outputDirectory`, `workspaceFolder`, `args`, `subcommand`, `positionals`, `options`, `openPreview`, `previewSteps` |
| `cadcam_analyze_editor` | `#cadcamAnalyzeEditor` | No parameters; analyzes the active NC/G-code editor |
| `cadcam_inspect_pdf` | `#cadcamInspectPdf` | Optional workspace-relative or absolute `file` and one-based `page`; defaults to the active PDF and page 1 |
| `cadcam_convert_pdf_to_dxf` | `#cadcamConvertPdfToDxf` | Required DXF `output` and confirmed `scale`; optional `file`, `page`, `inspectInMiniCAD` (default true). An existing output file is replaced |
| `cadcam_generate_cam` | `#cadcamGenerateCam` | Required existing drawing `source`, inline CAM `recipe` v1, per-operation `checks` and `output` (`.cnc`/`.dxf`); optional `openPreview`, `workspaceFolder` |
| `cadcam_postprocess` | `#cadcamPostprocess` | Required `.cnc` `source` and NC `output`; optional `postprocessor` (`Saved Setup`, `fanuc`, `itnc530`, `sin840d`, `amada_laser`), `programName`, `openPreview`, `workspaceFolder` |
| `cadcam_list_templates` | `#cadcamListTemplates` | Optional `query`, `tags`, `category` (`cad`/`scene`/`cam`) |
| `cadcam_get_template` | `#cadcamGetTemplate` | Required `id` |
| `cadcam_expand_template` | `#cadcamExpandTemplate` | Required `id`, optional `values` |

The original three machining knowledge tools are documented in [machining knowledge](machining-knowledge.md): `cadcam_machining_rules`, `cadcam_select_tool`, `cadcam_use_library_tool`.

All tool IDs match `onLanguageModelTool` activation events. Activation registers the drawing, 3D, CAM, postprocess, catalog, NC editor analyzer, PDF and template tools. The localized `modelDescription` values provide runtime guidance.

The user guide is [chat-tools.md](chat-tools.md). The verification report is [chat-tools-verification.md](chat-tools-verification.md).

## Routing

Use the dedicated tool when it matches; use the generic catalog tool for everything else.

- **Any machining request (STEP/DXF/CNC → NC)** → `cadcam_agent_guide` first. It returns the universal algorithm, defaults, XY feature map and examples; MCP clients can read the same content as `cadcam://guide`, `cadcam://instructions` and `cadcam://examples`. Apply the defaults without asking: stock is the finished-part bounding box with no allowance when unstated; the agent chooses tools; omit `maxRpm`/`maxFeedMmMin` unless stated; postprocessor is `fanuc` by default, `itnc530` for iTNC and `sin840d` for Sinumerik 840D.
- **New 2D drawing** → `cadcam_create_drawing`. It accepts ordered actions inline and creates the drawing directly in the editable Drawing Editor. No template, file, terminal or MCP server is needed. The action schema covers `rectangle`, `circle`, `line`, `centerline`, `arc` (`center`, `radius`, `start_angle`, `sweep`), `lwpolyline` (`vertices`, `closed`), `layer`, `hatch` and `dimension`, including ISO fits and explicit tolerances.
- **Native MiniCAD CAD recipe** → `cadcam_run_command` with `command: "createDrawing"` or `"applyCadRecipe"`. Pass the recipe inline in `recipe` (CAD v1 only) or use `inputs.recipe` for a file. This runs native MiniCAD and is not the Drawing Editor.
- **New 3D model** → `cadcam_create_3d_model` with an inline scene recipe. For a packaged parametric 3D model use `cadcam_list_templates` (`category: "scene"`), `cadcam_get_template`, `cadcam_expand_template` and pass the expanded scene as `scene`. `cadcam_run_command` with `create3DModel` remains available when a scene recipe file already exists.
- **CAM from an existing drawing** → read `cadcam_agent_guide`, then `cadcam_list_commands` with `workflow: "drawing-cam"`. For STEP/STP read `cadcam_inspect_model` geometry in `heightMap` and match `TOP` handles. For DXF/DWG/CNC inspect the actual geometry with `minicad.inspect` (`options.source`, `geometry: true`, `json: true`). Apply the guide defaults, query `cadcam_machining_rules` and `cadcam_select_tool` for measured features, use `cadcam_use_library_tool` to copy full native tool geometry and obtain project T, compose one CAM recipe, then call `cadcam_validate_cam`, `cadcam_generate_cam` and `cadcam_verify_program` in the same run without asking for per-step confirmation. It writes an inline recipe temporarily and runs real `minicad cam generate`.
- **Postprocess** → `cadcam_postprocess` with the resulting `.cnc`. `postprocessor` defaults to `fanuc`; map iTNC → `itnc530`, Sinumerik 840D → `sin840d`, AMADA laser → `amada_laser` automatically and do not ask for the version. The tool posts the program only; stock simulation is a separate verification step.
- **CAM command list** → `cadcam_list_commands` with `query: "CAM"`. The compact search now derives category words from real operation steps, so it includes `postprocess` as well as `generateCamOperations` and native `minicad.cam.*` commands.
- **G-code analysis** → `cadcam_analyze_editor` for the active editor (including unsaved edits), or `cadcam_run_command` with `command: "analyzeGCode"` for a saved file with an output report path.
- **PDF** → `cadcam_inspect_pdf`, then `cadcam_convert_pdf_to_dxf` with a confirmed `scale`.
- **Templates** → `cadcam_list_templates`, `cadcam_get_template`, `cadcam_expand_template`. Expansion is local and read-only; it does not run MiniCAD or write files.

## Direct creation of a new drawing

For a natural-language request to draw a new 2D part, the dedicated `cadcam_create_drawing` Language Model Tool accepts the entire ordered recipe in a single invocation. The agent does not need workspace file editing, an MCP server, or a template. It opens the actual editable Drawing Editor in the invoking VS Code window, applies each action with the existing geometry and edit history, and saves the exported DXF. It shows the steps by default and uses the normal workspace scope and confirmation.

For example, a 100 mm square with a centered 50 mm hole and two native dimensions (the illustrative square tolerance is ±0.1 mm):

```json
{
  "actions": [
    {"op":"rectangle","start":[0,0],"end":[100,100]},
    {"op":"circle","center":[50,50],"radius":25},
    {"op":"dimension","kind":"horizontal","points":[[0,0],[100,0]],"location":[50,-15],"symbol":"□","tolerance":{"format":"symmetric","upper":0.1}},
    {"op":"dimension","kind":"diameter","select":{"types":["CIRCLE"]},"location":[85,75],"fit":"H7"}
  ],
  "output":"dimensioned-square.dxf",
  "previewSteps":true
}
```

For a complete drawing and machining workflow, see [the plate recipes](../examples/README.md#plate-drawing-and-cam-recipes).

The live tool uses the Drawing Editor's own tolerance table and stroke font (default `GOST_AU.shx`). The generic `createDrawing` command uses native MiniCAD. An existing `output` file is never overwritten by `cadcam_create_drawing`; choose a new path.

## Compact catalog calls

- `{ "workflow": "drawing-cam" }`: an existing drawing or model to CAM/NC. Returns a focused workflow, three exact command schemas, the CAM recipe contract, example requests, a simulation verification request, milling recipe authoring guidance and `guide` (the same defaults, XY feature map, steps and validation rule as `cadcam_agent_guide`). Do not combine with other filters. Paths in examples are placeholders, and the FANUC postprocessor is an example.
- `{ "query": "postprocess" }`: a compact search over extension command IDs, localized names/descriptions, derived category terms and the native command index. Words must all match; it is not a natural-language ranking engine. No detailed schemas.
- `{ "commandIds": ["generateCamOperations", "postprocess"], "recipeFormat": "camRecipe" }`: exact schemas plus one recipe contract. Native IDs also work, e.g. `minicad.inspect`. Unknown IDs are rejected. At most 16 requested IDs; duplicates are removed.
- `{ "recipeFormat": "sceneRecipe" }`: one contract only. Allowed contracts are `cadRecipe`, `camRecipe`, `sceneRecipe`. It may also accompany `query` or `commandIds`.
- `{}`: the complete response, including usage, examples, all formats, limits, commands, native index and presets. Existing `app` / `subcommand` calls are unchanged; the filters cannot be combined with them. Workspace presets remain available through the full catalog.

`{ "query": "readReport" }` returns the compact entry for reading oversized saved agent reports. The same entry is present in the complete command list and returned by exact `commandIds: ["readReport"]`; it describes `reportId` and JSON Pointer, paging, filters and property selection without loading report contents into the catalog.

For CAM examples, `workflow: "drawing-cam"` is compact. The full unfiltered catalog is large (the recipe contracts alone are tens of kilobytes); call it only when the complete legacy response is genuinely needed.

## Native commands and schemas

`cadcam_run_command` accepts exact command IDs from the catalog. Native IDs accept `options` keyed by argument name (including positional arguments such as `source`), `positionals` in catalog order, or `subcommand` plus `options`. `options.help=true` is available when the catalog is insufficient. Unrestricted calls can pass unknown `--` flags; workspace-scoped LM calls require known catalog arguments so paths can be checked.

The existing `planJob()` / scoped path checks remain in force. Side-effecting tools (`cadcam_run_command`, `cadcam_create_drawing`, `cadcam_create_3d_model`, `cadcam_inspect_model`, `cadcam_validate_cam`, `cadcam_verify_program`, `cadcam_generate_cam`, `cadcam_postprocess`) return compact `prepareInvocation.confirmationMessages` (title and a short operation summary, no recipe or argument JSON). VS Code renders its documented confirmation UI: inline in Chat, or its standard confirm dialog for direct `vscode.lm.invokeTool` calls. The automatic VS Code tool confirmation can be skipped only through VS Code's own approval/auto-approval rules or when the invoking chat host already obtained approval. The extension's separate modal dialog with the full recipe/arguments was removed; `confirmRun()` remains only for repeated UI runs from Run History. Read-only tools return no extension confirmation messages. The full tool input remains in the VS Code tool-call details; the stable API provides no field to hide or collapse that parameters block (the `presentation`, `pastTenseMessage` and related fields belong to the proposed `chatParticipantPrivate` API and are not used). Inline CAM/scene temporary files are created inside the trusted workspace and removed after execution.

## PDF and templates

PDF inspection reads a single page in a local worker and returns `pageCount` for navigation. It exposes embedded text, positioned labels, paper dimensions, recovered curves and candidate dimensions with their printed labels. A large page can return truncated results or omit dimension matching when the vector drawing exceeds the analysis budget. Use printed dimensions and confirmed drawing scale when creating a CAD recipe. Scans require separate OCR.

For vector drawings, `cadcam_convert_pdf_to_dxf` can write the selected page and run the existing MiniCAD drawing inspection. For example, with a confirmed 1:10 page, call it with `{"file":"drawing.pdf","page":1,"output":"drawing.dxf","scale":10}`. The conversion retains vector outlines and embedded text. Review clipping, annotation linework, scale and contour handles before planning machining. An existing output file is replaced.

The template tools return a version 1 recipe after local validation; they do not launch MiniCAD. Expanded scene/CAM recipes can be passed inline to `cadcam_create_3d_model` / `cadcam_generate_cam`, so saving a recipe file is not required for those routes. CAD templates can be passed inline to `cadcam_run_command` with `command: "createDrawing"` (native MiniCAD) or saved and applied to an existing drawing. See [templates.md](templates.md) and [template-agent-prompt.md](template-agent-prompt.md).

## Command Palette versus language-model tools

Command Palette entries are the VS Code command contract, not individual language-model tools:

- 48 are executable through `cadcam_run_command` (catalog operations, presets and native command IDs);
- `cadcam.analyzeEditor` is exposed as the dedicated `cadcam_analyze_editor` tool;
- 11 are UI-only management commands: `openResult`, `engineeringResources`, `configureApplications`, `openSettings`, `addScenario`, `refreshScenarios`, `editScenario`, `repeatHistory`, `clearHistory`, `clearScenarios`, `deleteScenario`.

`cadcam_list_commands` only returns descriptions; `cadcam_run_command` executes them. The other dedicated tools are typed entry points over the same real operations, not duplicate CLI commands.

## Large reports

Reports over 64 KiB are stored in the user's `.cadcam/agent-reports` directory and the response contains a `reportId`, complete file path, byte count and collection paths. Use `cadcam_run_command` with `command: "readReport"` and string parameters, for example:

```json
{"command":"readReport","parameters":{"reportId":"<reportId>","path":"/contour_details","offset":"0","limit":"100","layer":"OUTLINE","properties":"handles,layer,bbox"}}
```

The same request can be passed to `cadcam run readReport`. The result contains `total`, `items`, and `nextOffset`. Filters support `layer`, `type`, and `handle`. JSON Pointer addresses nested properties. Full JSON remains available in the saved file.

The standalone CLI also exposes `list-templates`, `get-template`, `expand-template`, `inspect-pdf`, and `convert-pdf` with JSON requests. Editor analysis still requires an active editor in VS Code; standalone NC analysis uses a saved program.

## Visible execution

`cadcamRunCommand` opens completed engineering files (DXF/DWG, STEP/STL, CNC, NC, PDF and SVG) in their existing VS Code viewers unless `openPreview: false`. Successful workflow steps publish their outputs before starting the next step. Existing engineering preview tabs are refreshed rather than duplicated. Preview errors are warnings, not machining command failures.

For a user request to watch a drawing or solid being constructed, pass `previewSteps: true` to `createDrawing`/`cadcam_create_3d_model`/`create3DModel`. The extension displays native recipe prefixes in a separate read-only recipe inspector and waits for each webview frame acknowledgement. It does not modify an open editable document or its undo history. Scene previews use the shared OCCT WASM worker. Drawing previews use temporary DXF files via the ordinary CLI. This is additional computation, not native CLI streaming, so enable it only when requested. The original full recipe still runs through the normal workflow and writes the actual result. Closing the playback panel stops optional previewing; cancelling the LM call or the VS Code progress notification cancels the command. No artificial delays are inserted. This mode does not support incremental CAM calculation inside a single native command; finished CAM outputs are opened after the job.

Live progress is reported through the VS Code notification and CAD/CAM Output channel. The existing LM invocation/result contract remains unchanged; a registered LM tool cannot stream arbitrary chat messages through the stable VS Code 1.100 API.

## Validation performed

Run `npm run test:lm-real` with a VS Code executable and the real CLI paths. The runner launches a real VS Code Extension Host (`@vscode/test-electron`), activates the extension, and calls every tool through `vscode.lm.invokeTool`. It uses the real Drawing Editor webview, real MiniCAD CLI and real EGP CLI; no fake CLI or canned output is used. It auto-approves only the modal CAD/CAM command dialogs inside the isolated test host and records every approval.

The earlier verification run covered the original 12 tools, before the three machining knowledge tools were added. Key results:

- registration: all 12 tools present in `vscode.lm.tools` and all 12 `toolReferenceName` values declared with `canBeReferencedInPrompt: true`;
- square 100 mm with Ø50 H7: Drawing Editor state contained rectangle, circle and 3 native dimensions; all dimensions used `GOST_AU.shx`; the Ø50 H7 dimension had deviations `+0.025/0`; saved DXF, no error;
- bushing section Ø40 h12 / Ø20 H12 / 50 mm: Drawing Editor state contained 2 rectangles, 2 `gost_metal` hatches, 1 `DASHDOT` centreline, 3 native dimensions with deviations h12 `−0.25/0`, H12 `+0.21/0` and no fit on 50; saved DXF;
- 100×100×100 cube: `cadcam_create_3d_model` produced a STEP file; `minicad.3d.stats` reported a body volume of about 1,000,000 mm³; the template route (`cadcam_expand_template` → `cadcam_run_command create3DModel`) also produced a STEP file;
- native MiniCAD route: `cadcam_run_command createDrawing` with an inline recipe produced a DXF and `minicad.inspect` returned geometry with one contour for a 70×50 plate;
- CAM and postprocess: `cadcam_generate_cam` produced a CNC project; `cadcam_postprocess` and the generic `cadcam_run_command postprocess` both produced FANUC NC programs with the expected header (`O1001`, FANUC syntax note, G17/G21/G90, G54);
- catalog: `query: "CAM"` returned CAM commands including `postprocess`; workflow and exact command schemas were present;
- G-code: `cadcam_analyze_editor` on the active example returned `CLEAN` with statistics; `cadcam_run_command analyzeGCode` produced a JSON report;
- PDF: `cadcam_inspect_pdf` returned text and candidates for both pages; `cadcam_convert_pdf_to_dxf` produced DXF with `CIRCLE` and `PDF_GEOMETRY`, and replacing an existing output was verified;
- templates: list/get/expand worked against the packaged library.
- confirmation UI: side-effect tools completed with VS Code's `confirmationMessages` path; the test host auto-approved through VS Code's `chat.tools.global.autoApprove` test mode, and no extension-specific recipe dialog was opened.

Detailed per-call timings, approvals, input shapes and outputs are recorded in [chat-tools-verification.md](chat-tools-verification.md).

### Not verified by this automated run

No authenticated chat language model was available in the isolated Extension Host (`vscode.lm.selectChatModels()` returned an empty list). Therefore the following are **not** claimed as verified:

- autonomous tool selection by a specific model in a real VS Code Chat Agent conversation (including choosing between `cadcam_create_drawing` and `cadcam_create_3d_model`);
- the `#cadcam…` autocomplete list in the Chat UI (the manifest metadata and `toolReferenceName` declarations were verified, not the UI rendering);
- compatibility with any particular agent (GitHub Copilot Chat, Codex/ChatGPT, Claude Code or others). Compatibility depends on whether that agent forwards VS Code language model tools;
- real machine motion, collision or machining safety.

To verify selection in your own signed-in VS Code Chat, install the latest VSIX, open a trusted workspace, open **Tools** in Agent mode, search for `cadcam` and enable the 23 individual `cadcam_*` tools, then send the four natural-language requests from [chat-tools.md](chat-tools.md) in a fresh conversation. Record the first tool call and the produced file. A model's tool choice is not guaranteed by metadata tests.
