# CAD/CAM MCP verification, 2027-01-01

> Historical report. The dated run below covered the **22 tools that existed at that time**; the current extension declares **23** tools. `cadcam_agent_guide`, the MCP resources `cadcam://guide`, `cadcam://instructions` and `cadcam://examples`, `cadcam.mcp.enabled`, and the multi-window **Show MCP server** command are newer additions. They are covered by unit/metadata checks in the current tree but have **not** been verified in a real Extension Host with `npm run test:lm-real`; rerun that command to verify them. The current tree also routes more 3D work through OCCT WASM than the dated run did, so the table is historical, not a verification of the current implementation.

The dated run used 34 application calls to cover the 22 tools in each of three isolated VS Code runs. The routes were direct `vscode.lm.invokeTool`, the official MCP SDK client over Streamable HTTP, and `mcpServer/tool/call` in the Codex app-server binary bundled with OpenAI's VS Code extension 26.1218.102019. The SDK and Codex catalogs matched the VS Code names, descriptions and input schemas. The server used actual extension handlers, MiniCAD CLI and EGP CLI. See [reproduction instructions](chat-tools.md#mcp-server-and-integration-tests).

The installed Codex extension activated in a separate VS Code profile. The app-server test launched its executable separately. It did not submit prompts in the Codex panel or verify model tool selection. The Windows desktop automation connection was unavailable. The test hosts used VS Code test approvals in temporary profiles, so interactive confirmation and clipboard UI remain manual checks.

| Tool | Observed result on all three routes |
| --- | --- |
| `cadcam_create_drawing` | Three DXF drawings with 5, 8 and 3 entities. Square and hole dimensions measured 100, 100 and 50 mm. The section included two hatches. |
| `cadcam_create_3d_model` | Generated a STEP cube. All axes measured 100 mm. |
| `cadcam_inspect_pdf` | Read both pages of a two-page vector drawing, including positioned dimension text. |
| `cadcam_convert_pdf_to_dxf` | Exported three lines, a circle and two polylines. MiniCAD inspected both the new and replacement DXF. |
| `cadcam_list_commands` | Returned 18 CAM matches, the three-step drawing workflow and six requested command schemas. |
| `cadcam_analyze_editor` | EGP reported 325 motions on disk and 326 after an unsaved edit. The disk file stayed unchanged. |
| `cadcam_run_command` | Built a stepped STEP model, measured the cube, generated and inspected a 70 by 50 mm plate, postprocessed and analyzed NC. |
| `cadcam_generate_cam` | Generated one outside contour in a new CNC project. |
| `cadcam_postprocess` | Generated FANUC O1001 with T4, G54, a cut at Z-2 and M30. |
| `cadcam_list_templates` | Returned five scene templates. |
| `cadcam_get_template` | Retrieved the stepped-block parameter schema. |
| `cadcam_expand_template` | Expanded a 100 by 60 by 12 mm base with no recipe errors. |
| `cadcam_machining_rules` | Returned preferred strategies for milling an outside profile. |
| `cadcam_select_tool` | Selected an eligible outside-contour candidate for ISO K and carbide. |
| `cadcam_use_library_tool` | Copied a 10 mm, four-tooth mill as T4 into a separate project. |
| `cadcam_list_materials` | Returned nine materials. |
| `cadcam_get_cutting_profiles` | Matched one ISO K carbide profile. |
| `cadcam_list_library_tools` | Found the saved tool in the temporary SQLite database. |
| `cadcam_plan_operations` | Returned a draft profile operation with strategy choices. |
| `cadcam_validate_cam` | Passed native validation for one operation. |
| `cadcam_verify_program` | EGP completed simulation with zero diagnostics, clear collisions and computed stock. |
| `cadcam_inspect_model` | Measured cube volume of 1,000,000 cubic mm and exported the top projection. (The current implementation also returns the OCCT B-Rep height map; this was not part of the dated run.) |

Returned paths, run durations, generated operation IDs and database keys varied across workspaces. The two NC outputs and the square, section and PDF-derived DXF files matched byte for byte between routes. Simulation used the test fixture only. Machine limits and physical machine operation were outside this test.

## Additional checks

- Invalid template input, an unknown tool and a missing PDF produced errors. Two simultaneous template calls agreed. Cancellation reached the active editor tool and the next analysis succeeded.
- The dated run rejected requests with a browser Origin; the current code also enforces the exact Host header. There are **no tokens or credentials** in the MCP implementation: missing credentials are not a failure mode, and requests without an Origin and with the expected Host are accepted without authentication. Two separate VS Code profiles served their own tool catalogs. There is **no MCP stop command**; the listener stops when its extension host/window ends or, in the current version, when `cadcam.mcp.enabled` is set to `false`.
- The first CAM validation caught an absent versus null optional tooth-feed field. Fingerprints now treat omitted and null optional milling fields consistently while retaining numeric changes.
- Historical regression notes from the dated run: native Windows tests passed 507 tests; the Linux-only process cancellation test was skipped; the VS Code host suite passed 44 command checks plus 16 additional palette registrations. Those counts describe that run, not the current tree.
