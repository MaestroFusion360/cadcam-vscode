# CAD/CAM agent discovery

## What the agent can discover

The catalog includes 34 native MiniCAD commands and 8 native EGP commands. VS Code displays localized descriptions. Use the original command IDs, argument names and option values in requests. Native command searches accept English descriptions even when VS Code displays Russian text.

The extension uses VS Code's `contributes.languageModelTools` API; it does not implement its own chat agent or inject a system message into arbitrary chat sessions. See the [VS Code Language Model Tool API](https://code.visualstudio.com/api/extension-guides/ai/tools) and [contribution point reference](https://code.visualstudio.com/api/references/contribution-points#contributes.languageModelTools).

The manifest (`package.json`, `contributes.languageModelTools`) declares the tool IDs, prompt-reference names, tags, `modelDescription`, `inputSchema`, `canBeReferencedInPrompt: true` and `when: isWorkspaceTrusted`. The corresponding model descriptions resolve from `package.nls.json` / `package.nls.ru.json`. These descriptions and schemas are the information VS Code exposes to an agent for tool discovery; tool results are available only after invocation. Whether an individual chat provider forwards every tool or selects a subset is not controlled by this extension.

| Tool ID | Prompt reference | Input schema summary |
| --- | --- | --- |
| `cadcam_list_commands` | `#cadcamListCommands` | Optional `workspaceFolder`, legacy `app` / `subcommand`, new `workflow` / `query` / `commandIds` / `recipeFormat` |
| `cadcam_run_command` | `#cadcamRunCommand` | Required `command`; optional `preset`, `inputs`, `outputs`, `parameters`, `cwd`, `outputDirectory`, `workspaceFolder`, `args`, `subcommand`, `positionals`, `options` |
| `cadcam_list_templates` | `#cadcamListTemplates` | Optional `query`, `tags`, `category` |
| `cadcam_get_template` | `#cadcamGetTemplate` | Required `id` |
| `cadcam_expand_template` | `#cadcamExpandTemplate` | Required `id`, optional `values` |
| `cadcam_analyze_editor` | `#cadcamAnalyzeEditor` | Active NC editor |
| `cadcam_inspect_pdf` | `#cadcamInspectPdf` | Optional workspace-relative or absolute `file` and one-based `page`. Defaults to the active PDF and page 1. |
| `cadcam_convert_pdf_to_dxf` | `#cadcamConvertPdfToDxf` | Required new DXF `output` and confirmed `scale`. Optional `file`, `page`, and `inspectInMiniCAD` (defaults to true). |

All tool IDs match `onLanguageModelTool` activation events. Activation registers the command and template tools, the NC editor analyzer and both PDF tools. The localized `modelDescription` values provide runtime guidance. The template agent prompt is available as optional documentation.

PDF inspection reads a single page in a local worker and returns `pageCount` for navigation. It exposes embedded text, positioned labels, paper dimensions, recovered curves and candidate dimensions with their printed labels. A large page can return truncated results or omit dimension matching when the vector drawing exceeds the analysis budget. Use printed dimensions and confirmed drawing scale when creating a CAD recipe. Scans require separate OCR.

For vector drawings, `cadcam_convert_pdf_to_dxf` can write the selected page and run the existing MiniCAD drawing inspection. For example, with a confirmed 1:10 page, call it with `{"file":"drawing.pdf","page":1,"output":"drawing.dxf","scale":10}`. Use the returned DXF path as `inputs.source` for subsequent drawing commands. The conversion retains vector outlines and embedded text. Review clipping, annotation linework, scale and contour handles before planning machining.

The previous list description directed every engineering request to the full catalog. The previous template instructions also required an extra explicit request for a custom recipe. Those are plausible contributors to the reported behavior, not proven causes of the first DeepSeek session. No model's tool choice is guaranteed.

## Compact catalog calls

- `{ "workflow": "drawing-cam" }`: an existing drawing to CAM/NC. Returns a focused workflow, three exact command schemas, the CAM recipe contract, example requests, a simulation verification request and milling recipe authoring guidance. Do not combine with other filters. Paths in examples are placeholders, and the FANUC postprocessor is an example.
- `{ "query": "postprocess" }`: a compact search over extension command IDs, localized names/descriptions and the native command index. Words must all match; it is not a natural-language ranking engine. No detailed schemas.
- `{ "commandIds": ["generateCamOperations", "postprocess"], "recipeFormat": "camRecipe" }`: exact schemas plus one recipe contract. Native IDs also work, e.g. `minicad.inspect`. Unknown IDs are rejected. At most 16 requested IDs; duplicates are removed.
- `{ "recipeFormat": "sceneRecipe" }`: one contract only. Allowed contracts are `cadRecipe`, `camRecipe`, `sceneRecipe`. It may also accompany `query` or `commandIds`.
- `{}`: the original complete response, including usage, examples, all formats, limits, commands, native index and presets. Existing `app` / `subcommand` calls are unchanged; the new filters cannot be combined with them. Workspace presets remain available through the original full catalog.

`{ "query": "readReport" }` returns the compact entry for reading oversized saved agent reports. The same entry is present in the complete command list and returned by exact `commandIds: ["readReport"]`; it describes `reportId` and JSON Pointer, paging, filters and property selection without loading report contents into the catalog.

The implementation in `src/commands.ts` (list, lines 300 onward) uses the same operation definitions and native argument catalog as existing callers, not a duplicate command schema. No new CLI command is introduced. The existing standalone `list` action also accepts the optional filters through the shared implementation.

## Why the original response is large

Measured in a clean workspace without custom scenarios, using the actual `createCommands().list()` implementation and the same `JSON.stringify` / UTF-8 encoding as the language-model tool. No VS Code host or external application is needed to measure this serialization.

| Original top-level field | UTF-8 bytes (EN; value only) |
| --- | ---: |
| `formats` | 33,931 |
| `commands` | 11,212 |
| `nativeCommands` | 4,741 |
| `presets` | 3,126 |
| `usage` | 1,496 |
| `limits` | 824 |
| `examples` | 820 |

`formats.cadRecipe` is 16,443 bytes, `formats.sceneRecipe` is 16,811 bytes and `formats.camRecipe` is 635 bytes. Top-level property names and separators account for the remaining bytes.

| Request | EN bytes | RU bytes (bundle translation emulation) |
| --- | ---: | ---: |
| Full catalog `{}` | 56,234 | 61,787 |
| `workflow: drawing-cam` | 4,786 | 5,773 |
| `query: postprocess` | 293 | 400 |
| Two command schemas + CAM contract | 1,770 | 2,086 |

The EN unfiltered response was compared byte-for-byte with the original supplied archive and is identical. The workflow response is about 91.5% smaller. These are serialized byte counts, not model tokens. Custom presets, locale and host tool wrapping can change the observed total.

## Expected route for a natural request

Example user input: `Подготовь обработку по приложенному DXF и выведи программу Fanuc`.

1. The intended first tool call is `cadcam_list_commands` with `workflow: drawing-cam`.
2. Use `cadcam_run_command` with `command: minicad.inspect`, `options: { source: <actual drawing>, geometry: true, json: true }`. The native schema in `native-commands.json` documents the geometry switch; `src/minicad/selection.ts:40` already uses it for interactive drawing inspection. `inspectDrawing` without this switch is left unchanged for legacy calls. This explicit native inspection uses the registered extension tool and scoped executor, not a shell, and does not require writing a report file. Its structured report contains `contour_details` when supported by the installed CLI.
3. Select actual entity handles from the complete contour groups. Use a matching template only if its source geometry/layers fit; otherwise plan a custom version 1 recipe. Confirm missing machining values and file paths. Save the recipe through an authorized workspace editor after confirmation.
4. Invoke `generateCamOperations` with `inputs.source`, `inputs.recipe`, and `outputs.result` (`.cnc`). On success, invoke `postprocess` with the resulting CNC file, `parameters.postprocessor: fanuc` and `outputs.result` (`.nc`). The command schemas include the postprocessor choices, so a native help request is not needed for this route.

The existing `confirmRun()` (`src/extension.ts:517`, call at line 667) and `planJob()` / scoped path checks (`src/workflow.ts`) remain unchanged. The tool still requires confirmation before executing jobs. Recipe-file editing uses the agent's authorized workspace editor; its pre-write approval is guidance, not a new file-writing API or security mechanism. Inline report text is bounded by `src/agentResult.ts`; oversized structured reports are saved in full and returned with a reportId, then read with `readReport`. If an inline inspection report is truncated or missing fields, read the saved report instead of guessing missing handles. Milling authoring hints are based on `src/minicad/camRecipe.ts` and existing recipes, not a complete native CAM schema.

## Validation performed in the provided environment

- Targeted catalog/metadata tests in `test/catalog.test.cjs` passed; they cover legacy responses, native expansions, exact filters, compact search, validation of invalid filters and both locales' manifest metadata.
- The new test in `test/workflow.test.cjs` exercises the workflow's example requests through the existing restricted executor with a **fake CLI**. It verifies the exact native inspection flags, a handle returned in a mock report, generation and postprocessing request fields, and the reported paths `part-cam-recipe.json`, `part.cnc`, `part.nc`. The recipe fixture is not a production machining program; the fake CNC/NC outputs are not real MiniCAD output. The first call was explicitly chosen by the test, not by a language model.
- Direct execution of `test/catalog.test.cjs` and `test/workflow.test.cjs` after transpilation with the locally installed TypeScript: 45 passed, 1 skipped, 0 failed. This is not a full build or a strict typecheck. A VS Code host test was added in `test/vscode.cjs` to inspect registered metadata before the first LM tool call and exercise the compact catalog; it has not been run here.
- `npm ci --offline`: failed (`ENOTCACHED`). A registry fetch attempt also encountered `EAI_AGAIN`. Dependencies in the supplied lockfile are unchanged.
- `npm run format:check`: exit 127, `prettier` not found.
- `npm run check`: exit 127, `eslint` not found.
- `npm test`: exit 2, Webview TypeScript compilation could not resolve `three` / related declarations and other missing dependencies. The full test suite did not start.
- `npm run package`: exit 127, `vsce` not found; no VSIX was produced.

The original DXF from the DeepSeek report, a runnable MiniCAD CLI and an independent authenticated VS Code chat agent are not available here. No real machining calculation or independent agent selection is claimed. To verify automatic selection, start a fresh Agent-mode conversation with extension tools enabled, attach the original DXF and use the exact natural-language request above without hints. Record actual first tool call, subsequent calls, raw catalog payload bytes, confirmation decisions, and output file paths/status. Repeat with a fresh session for each model. A metadata or fake-CLI test cannot establish that a model will choose the correct tool by itself.

### Visible execution

`cadcamRunCommand` now opens completed engineering files (DXF/DWG, STEP/STL,
CNC, NC, PDF and SVG) in their existing VS Code viewers. For headless operation
set `openPreview: false`. Successful workflow steps publish their outputs before
starting the next step. Existing engineering preview tabs are refreshed rather
than duplicated. The normal workflow confirmation and workspace restrictions
still apply; preview errors are warnings, not machining command failures.

For a user request to watch a drawing or solid being constructed, pass
`previewSteps: true` to the `createDrawing` or `create3DModel` command. The
extension displays native recipe prefixes in a separate read-only recipe
inspector and waits for each webview frame acknowledgement. It does not modify
an open editable document or its undo history. Scene previews use the shared
persistent MiniCAD 3D worker (with the existing CLI fallback). Drawing previews
use temporary DXF files via the ordinary CLI. This is additional computation,
not native CLI streaming, so enable it only when requested. The original full
recipe still runs through the normal workflow and writes the actual result.
Closing the playback panel stops optional previewing; cancelling the LM call
or the VS Code progress notification cancels the command. No artificial delays
are inserted. This mode does not support incremental CAM calculation inside a
single native command; finished CAM outputs are opened after the job.

Live progress is reported through the VS Code notification and CAD/CAM Output
channel. The existing LM invocation/result contract remains unchanged; a
registered LM tool cannot stream arbitrary chat messages through the stable
VS Code 1.100 API.

### Large reports

Reports over 64 KiB are stored in the user's `.cadcam/agent-reports` directory and the response contains a `reportId`, complete file path, byte count and collection paths. Use `cadcam_run_command` with `command: "readReport"` and string parameters, for example:

```json
{"command":"readReport","parameters":{"reportId":"<reportId>","path":"/contour_details","offset":"0","limit":"100","layer":"OUTLINE","properties":"handles,layer,bbox"}}
```

The same request can be passed to `cadcam run readReport`. The result contains `total`, `items`, and `nextOffset`. Filters support `layer`, `type`, and `handle`. JSON Pointer addresses nested properties. Full JSON remains available in the saved file.

`engineeringResources` accepts a provider such as `minicad-milling`, `minicad-turning`, `egp-milling`, `egp-turning`, `egp-kinematics`, `egp-templates`, or `egp-generators`. It queries the existing native catalog. Native create/edit operations retain their existing command contracts.

The standalone CLI also exposes `list-templates`, `get-template`, `expand-template`, `inspect-pdf`, and `convert-pdf` with JSON requests. Editor analysis still requires an active editor in VS Code; standalone NC analysis uses a saved program.
