# STEP recognition and height queries

## Usage

Build with `npm ci` and `npm run compile`. The extension uses the pinned
`occt-wasm` package and TypeScript recognizers. Its CLI and VS Code tools use the
same local worker. This implementation has no native C++ API.

For `cadcam_inspect_model` or `node out/cli.js inspect-model -`, send

```json
{
    "source": "examples/fusion_sample.step",
    "heightPoints": [[0, 0], [10, 5]],
    "views": ["TOP"],
    "outputDirectory": "views-01"
}
```

Only `source` is required. The local OCCT worker computes model statistics and the height map. Optional DXF views use MiniCAD and go into a new directory. Add `includeTopology: true` for face and edge data.
Read `heightMap` directly or use `readReport` with its `reportId` and a JSON
Pointer such as `/features`, `/contours` or `/topology/edges` for large maps.
Request extra sections only where useful. STL has no STEP topology.

The independent CLI takes one request or a JSON array on stdin without MiniCAD.
Each item has a `source` and optional `heightPoints`. The result includes full
topology. Failed items return `version` and `error` and set a nonzero exit code.

```sh
echo '{"source":"examples/fusion_sample.step"}' | node out/afr/cli.mjs
```

For a browser, serve `out/afr/index.mjs` and `out/afr/occt-wasm.wasm` together
with their license files. Use the module in a worker for interactive applications.

```js
import { inspectStep } from './index.mjs';
const map = await inspectStep(await file.arrayBuffer(), { points: [[0, 0]] });
console.log(map.regions, map.features, map.samples);
```

For parametric tests, `inspectShape(kernel, handle, options)` operates directly
on a caller-owned OcctKernel shape. It releases temporary handles on return.

## Design and verification plan

Use the OCCT WebAssembly build in a worker. The preview's mesh has no face incidence,
trimming wires or reliable edge identity. The separate recognition module accepts STEP bytes,
uses OCCT's standard STEP transfer to mm, and checks the transferred shape with isValid.
The binding cannot audit all translator corrections or certify that every input entity was
transferred. IDs describe the transferred B-Rep. Do not heal, sew, unify, tessellate or rewrite it.

1. Index solids, shells, faces, wires, edges and vertices. Keep oriented edge uses,
   including repeated seams. Follow vertex connectivity around each planar wire.
   Build the [attributed adjacency graph](https://www.analysissitus.org/features/features_aag.html)
   from shared topology. Use oriented normals and the directed edge tangent for the local
   dihedral sign. A sign measured at one point cannot certify a varying-angle edge.
2. Keep parallel planar regions separate even at equal Z. An outer loop bounds a region,
   inner loops remove material from that face. A rising island and a descending cavity
   have opposite signed displacements to the next rim. Evaluate arbitrary XY heights
   by first intersection with the B-Rep from above, including non-planar surfaces.
3. Match a complete rim to its opposite boundary through the adjoining wall faces.
   A circular bore requires a complete coaxial cylindrical wall and a verified exit,
   planar bottom or apex. A counterbore requires a coaxial smaller opening in an
   annular floor. A conical entry also admits a chamfer interpretation.
4. Distinguish cylindrical and conical patches by oriented radial normal. A turning
   profile requires connected coaxial surfaces. Steps and grooves require adjoining
   shoulders and a derivable radial or axial extremum. No machining process follows
   from rotational symmetry alone.
5. Check closed pockets, bosses and slots using wire roles, wall directions and
   end planes. Straight round-ended slots require parallel lines and semicircular
   ends of matching radius. Curved constant-width slots require concentric arcs and
   matching end closures. Open pockets and ledges need a partial wall boundary.
   Fillets require tangency to both supports. A bevel needs identified supports and
   offsets. Unproven interpretations must stay unresolved.
6. Verify with generated solids, transformations, alternate units, malformed data,
   STEP files from other exporters and the full host path. Track unsupported regions
   and performance separately from confirmed geometry.

## Contract

The standalone ES module exposes inspectStep(bytes, options). Version 1 uses mm,
radians, right-handed model coordinates and zero-based topology IDs local to one
import. The height map uses the original XY plane and +Z for TOP. Feature frames
use the supporting plane and its outward normal. Symmetric shapes have no unique
intrinsic X direction or persistent numbering across independent exports.
A contour ID references a boundary of exactly one face. Edge indices are never
DXF handles. Related features may share support faces. Geometry alone cannot
recover construction history, machining order, tool choice, stock or accessibility.

| Field | Meaning |
| --- | --- |
| `regions` | All horizontal planar faces including undersides and covered floors. Follow `outer` and `inner` by contour ID. Use `normalZ` to distinguish facing directions. |
| `contours` | Horizontal wire segments with oriented endpoints and signed circular sweep. Check `ordered` before using a sequence. Other curves refer to the topology edge. |
| `samples` | First TOP intersection at each requested XY, in request order. A miss returns null Z and face. At shared boundaries the face may be non-unique. |
| `features` | Prismatic features identified by complete wall and rim adjacency. Follow `contour` and `oppositeContour` to the support and opposite wires. Use `includeTopology` for tilted wires. |
| `ledges` | Open floor boundaries with a measured rise to parallel top faces. For a surrounding land follow the boss support face and its inner contour. |
| `profiles` | Complete circular sections of cylindrical and conical bands, annular shoulders and rectangular grooves. |
| `transitions` | Measured bevel offsets or tangent radii and possible interpretations. |
| `unresolved` | Faces outside verified closed features. Some still have measured regions, profiles or transitions. |
| `topMatches` | Host only, after TOP export. An exact group of LINE, ARC or CIRCLE handles, or a reason for failure. Multiple levels may project to the same group. |
| `topology` | Indexed OCCT shapes, use orientation and adjacency by edge. Only elementary surfaces carry analytic parameters. |

For horizontal features, `zStart` and `zEnd` follow the support and opposite rims.
For a raised boss this is a rise. For a TOP cavity this is a drop. `depth` measures
their axial separation. A conical bottom also has `apex` and `totalDepth`.
Stepped bores retain related segments. A full through opening can be seen from
either side, so its reporting direction is a convention. No geometry value sets
a machining allowance, safe move, setup or tool depth.

## Limits and regression checks

Run `node --test test/afr.test.cjs` after compilation. The repository test uses
the Fusion sample and OCCT solids. A local ASCON regression also runs when
`tmp/PRIMER/PRIMER.stp` exists. It checks the planar regions, contour geometry,
the boss, flat-bottom recess and six conical bottoms.

This is a partial recognizer. Arbitrary interacting cuts, split support planes,
non-analytic equivalents, tapered pockets, freeform transitions, and incomplete
or non-manifold solids require additional checks. A successful transfer does not
certify the original STEP file. A missing match or feature is not proof of absence.
The binding exposes no complete per-entity tolerance or transfer audit. Current
comparisons use OCCT confusion and angular precision. A representative cross-CAD
corpus, memory and runtime limits, and cross-platform qualification remain open.
