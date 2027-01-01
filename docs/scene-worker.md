# OCCT WASM and MiniCAD workers

The scene editor, model inspection, measurements, AFR and STEP/STL export share
one lazy Node worker per host. The STEP viewer runs a browser worker in its
isolated webview. Both use the same pinned `out/afr/occt-wasm.wasm` binary.
No native process starts on activation.

The host serializes requests, releases temporary shape handles after each job
and reuses the most recent single STEP import when the source bytes match.
An idle worker terminates after 30 seconds. Cancelling an active computation
terminates its worker. The next request initializes a fresh kernel.

**Save** stores the scene v1 recipe. **Export STEP** writes the full geometry
of visible bodies in world coordinates. Recipes with `resolve` history use the
MiniCAD CLI for this export, just as they use it for preview and measurements.
Display sections only clip the preview.
**Apply** runs the native MiniCAD recipe. The native CLI remains responsible
for `resolve` history references, DXF projection, profile extrusion and revolution,
and CAM transfer. The local exporter writes placed bodies and does not recreate
an imported assembly's original product hierarchy. Use MiniCAD for native
material density and mass data. STL sources remain mesh inputs.

The following CAM protocol and historical measurements refer to MiniCAD's
separate `3d worker` process.

## CAM transactions (MiniCAD 0.9.40)

`cam` accepts `source`, `output` and optional `edits`, `order`, `regenerate`, `setup`,
`tools`, `turning_tools`. It loads once, applies edits, reorder and regeneration,
then writes one separate CNC/DXF output. Setup and each tool family are complete
replacement structures. Preserve fields not exposed in the form, including
`post_formats`. Empty tool arrays mean removing that family; empty selection arrays
are omitted. MiniCAD accepts `edits: []` as a copy, but rejects a request without any
change fields. The extension avoids unnecessary no-op requests.

`cam-excel` accepts `source`, `output` (XLSX) and optional `overwrite`. `cam-stock`
accepts `source`, optional `operations`, and optional `output` (STL/STEP). Its stop
is the last selected operation in saved order, including all earlier operations on
the same sheet. Without a stop it uses the active sheet. Stock requires milling
Setup and current paths. Its full report, verification limits and STL are returned
to the panel; it is separate from EGP machine-program verification.

CamSession serializes exports with Save/Recalculate/Discard, materializes the draft
to a temporary CNC and keeps the original unchanged. Export output is staged and
cleaned on success, error or cancellation. XLSX bytes are published through VS Code's
filesystem after successful native completion.

Only an absent worker or the exact unsupported-method reply `Expected preview, stats
or topology` permits CLI fallback. Geometry errors, timeouts, cancellation and
protocol errors are never replayed. A CLI build without the corresponding command
requires an upgrade. For files with no embedded tool table, Tools reads the derived
table via the existing `cam list --summary --json` CLI command, without applying the
draft. No schema-discovery method is provided by MiniCAD 0.9.40: form enums and fields
follow that version's schema and MiniCAD performs final validation.

## Reproducing the benchmark

From the MiniCAD checkout, run its virtual environment Python with the script
from this repository. The baseline uses the separate CLI path and can be
captured before updating MiniCAD. The comparison checks the full stats report
and SHA-256 of every named STL for every sample. Use the same input paths.

```sh
python ../cadcam-vscode/scripts/benchmark-scene.py --baseline before.jsonl examples/cli/cli-3d-scene.json examples/cli/cli-3d-workspace.json
python ../cadcam-vscode/scripts/benchmark-scene.py --compare before.jsonl --repeats 6 examples/cli/cli-3d-scene.json examples/cli/cli-3d-workspace.json
```

## Windows measurements, 2026-12-15

Measured in the same MiniCAD Python 3.13 environment on the same files.
The original path ran once per model. The warm worker values are medians
of five updates after the first request for each model, in one process.
All twelve responses matched the CLI reports and all named STL hashes.

| Recipe | Path | Processes started | History builds | Init ms | Recipe ms | Export ms | Elapsed ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| cli-3d-scene.json | CLI | 5 | 5 | 19980 | 409 | 43.94 | 22709 |
| cli-3d-scene.json | Warm worker | 0 | 1 | 0 | 7.04 | 0.34 | 28.65 |
| cli-3d-workspace.json | CLI | 3 | 3 | 4330 | 758 | 10.97 | 6234 |
| cli-3d-workspace.json | Warm worker | 0 | 1 | 0 | 43.30 | 1.22 | 53.02 |

The first worker handshake took 9822 ms. The first request for the four-body
scene took a further 1037 ms. The first workspace request in that process took
391 ms. Startup varies with machine load and filesystem cache.

CLI init sums interpreter launch and module imports through OCP across the
stats and export processes. Recipe time measures scene loading and history.
CLI export includes tessellation and STL file writing. Worker statistics include
tessellation (20.17 and 8.17 ms), so export reuses that mesh and measures
section clipping, STL serialization and base64 encoding. Total time also
includes other work such as CLI shutdown, report processing and pipe I/O.
The measurement ends before WebGL rendering. Timings are local observations.

The packaged Windows CLI was also exercised through the compiled TypeScript
client. One PID served both example files, topology requests and validation
after a deliberately invalid path. The first request including process launch
took 15429 ms and the first workspace request took 739 ms. The two repeated
previews took 32 and 65 ms. These are individual integration checks and include
temporary recipe I/O. They are separate from the Python benchmark above.

## Preview latency during stock calculation

After `npm run compile`, run `node scripts/bench-worker-queue.cjs examples/fusion_sample.step examples/fusion_sample.cnc 20`. Use a saved milling project with current paths. The default executable is `minicad`. Set `CADCAM_MINICAD_LAUNCHER` to a JSON launcher such as `{"path":"python","args":["/absolute/path/to/cad_cli.py"]}` to use another installation.

The benchmark warms both requests, then alternates a standalone preview with a preview queued immediately after a stock calculation on the same worker. It reports handshake time and nearest-rank p50, p95 and maximum latency in milliseconds. Queued latency includes the stock calculation. Rendering and local section controls are outside the measurement. The script requests no output files.
