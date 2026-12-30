# CAD/CAM Tools chat tool verification report

Verification date: 2026-12-29. Checked sources: `D:\github\cadcam-vscode` version 0.4.9 (current working tree based on commit `d0e833a` plus the fixes described below) and the related MiniCAD checkout at `D:\github\minicad`. The version was not changed.

## Summary

- **12 tools** registered and verified (the original 9 plus 3 new tools).
- **23 real `vscode.lm.invokeTool` calls** in a real VS Code 1.151.1 Extension Host; all returned a successful result.
- **Real** `minicad_cli.exe` and `easy_gcode_plot_cli.exe` were used. No fake CLI, canned result files or MCP were used.
- All four required natural-language requests were checked (square with Ø50 H7 hole, bushing section, 100 mm cube, CAM command list), together with native CAD recipes, CAM, postprocessing, G-code analysis, PDF, templates and every other tool.
- **12 defects were found and fixed** across the full verification cycle: the original implementation gaps, two real `lwpolyline` failures, the `languageModelToolSets` registration failure that hid all tools in normal VS Code, invalid boolean JSON Schema keywords, and the confirmation dialog that showed full recipe JSON.

## Environment and method

| Item | Value |
| --- | --- |
| VS Code | 1.151.1 (`.vscode-test` archive, launched through `@vscode/test-electron`) |
| Extension | `MaestroFusion360.cadcam-vscode` from `D:\github\cadcam-vscode` |
| MiniCAD CLI | `D:\github\minicad\dist\minicad_cli\minicad_cli.exe` |
| EGP CLI | `D:\github\easy_gcode_plot\dist\easy_gcode_plot_cli.exe` |
| Test | `test/lm-tools-real.cjs` through `npm run test:lm-real` |
| Workspace | temporary trusted folder created by the test |
| Confirmations | VS Code's documented `confirmationMessages` path; the isolated test host enabled VS Code's `chat.tools.global.autoApprove` test mode, so no extension-specific modal was opened (0 extension dialogs) |

The test activates the extension, checks the contents of `vscode.lm.tools`, then invokes tools through the public `vscode.lm.invokeTool`. For `#cadcamCreateDrawing` it also reads the open webview state through the test-only Drawing Editor debug protocol: it checks the real document entities, fonts, tolerances, hatching and centreline, not just the returned JSON.

The log of the final run after the confirmation change is `C:\Users\user\AppData\Local\Temp\cadcam-lm-real-PsKhxF\lm-verify.jsonl` (temporary workspace). Reproduction:

```powershell
$env:CADCAM_VSCODE_EXECUTABLE = 'D:\github\cadcam-vscode\.vscode-test\vscode-win32-x64-archive-1.151.1\Code.exe'
$env:CADCAM_REAL_MINICAD = 'D:\github\minicad\dist\minicad_cli\minicad_cli.exe'
$env:CADCAM_REAL_EGP = 'D:\github\easy_gcode_plot\dist\easy_gcode_plot_cli.exe'
npm run test:lm-real
```

## Registration and metadata

- All 12 tools are present in `vscode.lm.tools`:
  `cadcam_create_drawing`, `cadcam_create_3d_model`, `cadcam_inspect_pdf`, `cadcam_convert_pdf_to_dxf`, `cadcam_list_commands`, `cadcam_analyze_editor`, `cadcam_run_command`, `cadcam_generate_cam`, `cadcam_postprocess`, `cadcam_list_templates`, `cadcam_get_template`, `cadcam_expand_template`.
- All 12 declare `toolReferenceName` and `canBeReferencedInPrompt: true`; therefore the names `#cadcamCreateDrawing`, `#cadcamCreate3DModel`, `#cadcamGenerateCam`, `#cadcamPostprocess`, `#cadcamListCommands`, `#cadcamRunCommand`, `#cadcamAnalyzeEditor`, `#cadcamInspectPdf`, `#cadcamConvertPdfToDxf`, `#cadcamListTemplates`, `#cadcamGetTemplate`, `#cadcamExpandTemplate` are present in the manifest.
- `contributes.languageModelToolSets` is **absent**. It requires the proposed `contribLanguageModelToolSets` API; declaring it in a normal VS Code 1.151 installation produced the log message `Extension 'MaestroFusion360.cadcam-vscode' CANNOT register language model tools because the 'contribLanguageModelToolSets' API proposal is not enabled` and hid the tools through a generated hidden tool set. After removal the tools are listed individually in the Tools picker.
- `vscode.lm.selectChatModels()` returned an **empty list** in the isolated host; the VS Code log also reports `No signed-in session resolved for resource: https://api.github.com`. No authenticated model was available for testing autonomous tool selection in Agent chat in this environment.

## Results by tool

Times are `vscode.lm.invokeTool` durations in milliseconds as recorded in the log.

| Tool | Calls | Time (ms) | Result and evidence |
| --- | ---: | --- | --- |
| `cadcam_list_commands` | 3 | 501, 423, 394 | `query: "CAM"` returned 26 commands, including `generateCamOperations`, `postprocess` and native `minicad.cam.*`. `workflow: "drawing-cam"` returned exactly `minicad.inspect`, `generateCamOperations`, `postprocess`, the `camRecipe` contract and three example requests. Exact `commandIds` with `recipeFormat: "camRecipe"` returned 6 schemas. |
| `cadcam_create_drawing` | 3 | 1011, 770, 542 | All three calls returned `status: "ok"` and wrote DXF files. See the natural-language and Drawing Editor section below. |
| `cadcam_create_3d_model` (new) | 1 | 2387 | 100×100×100 mm cube: created `chat-cube.step` (16 936 bytes, starts with `ISO-10303-21`). An independent `minicad.3d.stats` on the resulting STEP reported a `chat-cube` body with volume `999999.9999999999` mm³ (about 1,000,000 mm³). |
| `cadcam_generate_cam` (new) | 1 | 1646 | `source: cam-plate.dxf`, inline CAM recipe, `output: chat-cam.cnc`: `status: "ok"`, CNC project created (5 961 bytes). |
| `cadcam_postprocess` (new) | 1 | 1290 | `chat-cam.cnc` + `postprocessor: fanuc`: created `chat-cam.nc` (491 bytes); header contains `%`, `O1001`, `(FANUC_MILL SYNTAX ONLY - MACHINE LIMITS NOT VERIFIED)`, `G90 G17 G21 G40 G49 G80`, `G54`. |
| `cadcam_run_command` | 6 | 6082, 3138, 1979, 1387, 1297, 3079 | All `status: "ok"`: template scene → `template-cube.step`; `minicad.3d.stats` on `chat-cube.step`; native `createDrawing` with an inline recipe → `cam-plate.dxf` and `cam-plate.cam.json`; `minicad.inspect` with `geometry: true, json: true` → 1 contour, bounds `[0,0,70,50]` mm; FANUC `postprocess` → `chat-cam-generic.nc`; `analyzeGCode` → `analysis-report.json` (5 704 bytes). |
| `cadcam_analyze_editor` | 1 | 4066 | Active editor with `fanuc-mill.nc` (unsaved document text): `current.status: "CLEAN"`, statistics and diagnostics present. |
| `cadcam_inspect_pdf` | 2 | 6001, 160 | Page 1: `pageCount: 2`, text `40 \nBracket drawing`, 2 positioned texts, 1 dimension candidate; page 2: `Notes on page two`. |
| `cadcam_convert_pdf_to_dxf` | 2 | 1264, 1187 | DXF created (`pdf-drawing.dxf`, 7 836 bytes), `geometry.circle: 1`, layers including `PDF_GEOMETRY`, `miniCadInspection.status: "ok"`, MiniCAD arguments include `inspect … --json`. Converting again over the existing file replaced it (the file again contains `CIRCLE`), matching the corrected description. |
| `cadcam_list_templates` | 1 | 463 | `category: "scene"` returned 7 templates: `bracket`, `flange-3d`, `l-bracket`, `plate-with-holes`, `scene`, `scene-actions`, `stepped-block`. |
| `cadcam_get_template` | 1 | 20 | `id: "scene"` returned the parameter schema, including `width.type: "number"`. |
| `cadcam_expand_template` | 1 | 20 | `id: "scene"`, `values: {width:100, height:100, thickness:100}`: `errors: []`, `recipe.version: 1`, body size `[100,100,100]`. |

Total: **23 calls, 0 errors, 40 305 ms**, 0 extension modal approvals (VS Code auto-approval test mode), **16 files** created in the test workspace.

## The four required natural-language requests

Important: the action lists for `cadcam_create_drawing` below were assembled manually for a direct tool call by the test. This verifies execution and output quality, but does **not** prove that a language model will independently choose the tool and produce exactly those actions. Autonomous model selection was not tested (see limitations).

### 1. "Draw a 100 mm square with a Ø50 H7 hole and dimensions."

`cadcam_create_drawing` returned `status: "ok"`, `entity_count: 5`, `chat-square-h7.dxf` (7 462 bytes).

Open Drawing Editor snapshot:

- entities: `rectangle`, `circle`, `dimension`, `dimension`, `dimension`;
- dimensions: `□100`, `□100`, `⌀50 H7`;
- all three dimensions use `GOST_AU.shx`;
- Ø50 H7 tolerance: `{format: "deviations", upper: 0.025, lower: 0}`;
- after saving, `dirty: false` and `documentSource` points to `chat-square-h7.dxf`;
- the DXF contains `DIMENSION` and the `GOST_AU` style.

### 2. "Create a longitudinal section of a bushing Ø40 h12, Ø20 H12, 50 mm long, with hatching."

`cadcam_create_drawing` returned `status: "ok"`, `entity_count: 8`, `chat-bushing-section.dxf` (8 701 bytes).

Open Drawing Editor snapshot:

- entities: 2 `rectangle` (section walls), 2 `hatch`, 1 `line` (`centerline: "DASHDOT"`, layer `0`), 3 `dimension`;
- both hatches use `pattern: "gost_metal"`;
- dimensions: `⌀40 h12` with deviations `0 / −0.25`, `⌀20 H12` with deviations `+0.21 / 0`, length `50` with no fit;
- all dimensions use `GOST_AU.shx`;
- the DXF contains 2 `HATCH` entities, `GOST_AU` and the `DASHDOT` centreline type.

### 3. "Create a 100×100×100 mm cube."

The new `cadcam_create_3d_model` accepted `scene: {version:1, objects:[{name:"cube", primitive:"box", size:[100,100,100]}]}` and `output: "chat-cube.step"`. It created a 16 936-byte STEP file; an independent `minicad.3d.stats` on the file confirmed a body with volume of about 1,000,000 mm³.

The template route was also verified: `cadcam_list_templates(category:"scene")` → `cadcam_get_template("scene")` → `cadcam_expand_template` → `cadcam_run_command(create3DModel)` created `template-cube.step` (16 939 bytes).

### 4. "Show the available CAM commands."

`cadcam_list_commands` with `query: "CAM"` returned 26 commands, including `generateCamOperations`, `postprocess`, `minicad.cam.generate`, `minicad.cam.postprocess`, `minicad.cam.stock-removal`, `minicad.cam.export-excel`, tool library commands and others. This is a compact list without full schemas; use `commandIds` or `workflow: "drawing-cam"` for full schemas.

## Problems found and fixed

1. **Conflicting routing in `modelDescription`.** The template tool told the agent to search templates first for any new drawing/part/3D model, while `cadcam_create_drawing` and the old README said to act directly. The agent received contradictory instructions. Fixed in `package.nls.json` and `package.nls.ru.json`: 2D goes directly to `cadcam_create_drawing`, simple 3D goes to `cadcam_create_3d_model`, and templates are for parameterized/ready-made parts. Stale sentences were removed from README and `docs/agent-discovery.md`.

2. **The `cadcam_create_drawing` schema omitted fields the Drawing Editor accepts.** Added `vertices`, `closed`, `start_angle`, `sweep`, `visible`, `locked`, `show_fit` and `source_index`, with descriptions and Russian translations. Without `start_angle`/`sweep` and `vertices`/`closed` the model could not correctly call `arc` and `lwpolyline`.

3. **Real `lwpolyline` failure #1: recipe validation.** `cadcam_create_drawing` with 2D vertices returned `Operation 4: Vertices: each vertex needs X, Y and bulge`. `parseInvocation` validated the recipe through `validateCad`, but the existing `normalizeCad` was never called. `src/commands/commands.ts` now normalizes 2D vertices to `[x, y, bulge]` before validation; a unit test was added.

4. **Real `lwpolyline` failure #2: webview geometry.** After the validation fix, the call returned `Invalid contour vertex`: `src/recipeEditor/drawing-editor/commands/agent-recipe.ts` passed 2D vertices to `G.Contour`, which requires three components. Fixed: the webview appends `bulge = 0` to 2D vertices. The schema accepts both `[x, y]` and `[x, y, bulge]`. The final run with `arc` and `lwpolyline` passed.

5. **`cadcam_analyze_editor` used the long `modelDescription` as `userDescription`.** Added a dedicated `tool.editor.user` key in both languages and tags.

6. **Incorrect PDF→DXF overwrite description.** The text claimed "An existing file is never overwritten", but `convertPdfToDxf` replaces the file through `rename`. The description now says "existing file is replaced" (EN/RU); the test verified replacement of an existing `pdf-drawing.dxf`.

7. **The `CAM` catalog search did not find top-level `postprocess`.** Added derived keywords from the real operation steps (`src/commands/commands.ts`, `commandKeywords`): the CAM search now returns 26 commands including `postprocess`. Command schemas did not change.

8. **Nine tools forced the agent through `cadcam_run_command` and heuristic routing.** Added dedicated `cadcam_create_3d_model`, `cadcam_generate_cam` and `cadcam_postprocess` tools with inline recipe schemas and examples in `modelDescription`. Activation events, NLS (EN/RU), tests and the user guide were updated. Total tool count: 12.

9. **Floating-point noise in the diameter report.** `measured` for Ø50 returned `49.99999999999999`. Rounding the report to 9 decimals in `src/recipeEditor/drawing-editor/commands/agent-recipe.ts` returns `50`; geometry and dimension text are unchanged.

10. **`languageModelToolSets` hid every CAD/CAM tool in normal VS Code.** The tool-set contribution requires the proposed `contribLanguageModelToolSets` API. The normal VS Code log showed `Extension 'MaestroFusion360.cadcam-vscode' CANNOT register language model tools because the 'contribLanguageModelToolSets' API proposal is not enabled`, and the tool handler placed all tools of an extension that declares tool sets in a generated hidden tool set. The contribution was removed; the 12 tools are declared individually and appear in the Tools picker after reload.

11. **Boolean `additionalProperties` produced VS Code manifest diagnostics.** VS Code validates `languageModelTools.inputSchema` against `vscode://schemas/toolsParameters`, where `additionalProperties` is typed as an object schema. All 8 `true` and 11 `false` values were replaced by `{}` and `{"not": {}}` respectively; JSON semantics are unchanged and the diagnostics are gone.

12. **The confirmation dialog showed the full recipe and command arguments.** The white modal from the reported screenshot was created by the extension itself (`vscode.window.showWarningMessage({ modal: true, detail })` in `confirmRun` and `cadcam_create_drawing`), not by the Language Model Tools API. Side-effecting tools now return compact `prepareInvocation.confirmationMessages` (`title` plus a short operation/output summary). VS Code renders its documented confirmation UI, the extension modal was removed, and `confirmRun` remains only for repeated UI runs from Run History. No recipe or executable-arguments JSON is placed in the confirmation message; the full input stays in VS Code's tool-call details. The screenshot-specific command `postprocess` now confirms with "Postprocess {source} with {processor}? Output: {output}." and no JSON.

Two pre-existing test inconsistencies were also fixed: `test/workflow.test.cjs` now includes the `dimensioned-square.json` example, and `l10n` plus the `drawingLabelKeys` catalog now contain the missing `Drawing is unavailable` and `Select a circle or arc first` strings (without them the regular `npm test` failed on localization).

## Standard checks

| Command | Result |
| --- | --- |
| `npm run compile` | passed (TypeScript + webview typecheck + preview assets) |
| `npm test` | **440 tests: 423 pass, 0 fail, 17 skipped** |
| `npm run test:vscode` | passed: Extension Host with the test CLI exercised all commands and registered tools; verified 24 additional native palette entries |
| `npm run test:lm-real` | **23 calls, 12 tools, 0 errors**, 40.3 s, real MiniCAD and EGP; VS Code `confirmationMessages` path exercised with VS Code's auto-approval test mode |

## Limitations and what still must be checked manually

The isolated Extension Host had **no authenticated chat model** (`vscode.lm.selectChatModels()` → `[]`). Therefore the actual results confirm:

- tool registration and presence in `vscode.lm.tools`;
- correctness of `modelDescription`, `inputSchema` and `toolReferenceName` in the manifest;
- execution of every tool through `vscode.lm.invokeTool` with the real applications;
- creation and content of Drawing Editor documents.

Not confirmed automatically:

- autonomous tool choice by a specific model in a real Agent chat (including choosing between `#cadcamCreateDrawing` and `#cadcamCreate3DModel` from a prompt without `#`);
- the `#` autocomplete list in the Chat UI;
- the exact visual layout and button labels of VS Code's confirmation UI in the user's chat host (the extension passes only `title` and `message`; VS Code renders the buttons and any tool-input details block). The agent host may also show its own permission prompt, which the extension does not control;
- compatibility with a particular chat agent (GitHub Copilot Chat, Codex/ChatGPT, Claude Code, etc.). It depends on whether the agent forwards VS Code tools to the model; the extension cannot force that;
- real machine motion, collisions or machining safety. The FANUC file carries MiniCAD's standard note `FANUC_MILL SYNTAX ONLY - MACHINE LIMITS NOT VERIFIED`.

Manual tool-selection check:

1. Install the updated 0.4.9 VSIX (12 individual tools, no `languageModelToolSets`).
2. Open a trusted workspace with `cadcam.minicad.cliPath` and `cadcam.egp.cliPath` configured.
3. In Chat, switch to **Agent** mode, open **Tools**, search for `cadcam` and enable the 12 `cadcam_*` tools.
4. In a new conversation, send without `#`: "Draw a 100 mm square with a Ø50 H7 hole and dimensions", then "Create a 100×100×100 mm cube", "Show the available CAM commands".
5. Record which tool the model called first and which file was created; repeat with explicit `#cadcamCreateDrawing`, `#cadcamCreate3DModel`, `#cadcamListCommands`.
6. For the square and bushing, open the created DXF in Drawing Editor and visually check the GOST font, dimensions, tolerances and hatching.
7. Check that the confirmation for a side-effecting tool shows only the compact operation summary and that the tool-call details still expose the full input.
