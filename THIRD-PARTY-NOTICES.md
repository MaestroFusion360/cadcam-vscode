# Third-party notices

The scene editor, STEP viewer and model inspection bundle [occt-wasm 5.32.1](https://github.com/andymai/occt-wasm/tree/v5.32.1)
under MIT with Open CASCADE Technology (LGPL-2.1-only with the OCCT exception)
and RapidJSON. The VSIX includes the upstream licenses and source build instructions
in `out/afr/`. The standalone `occt-wasm.wasm` asset can be replaced with a
compatible rebuild. See `out/afr/SOURCE.txt` for the exact OCCT revision.

CAD/CAM Tools is distributed under the GNU General Public License v3.0 only
(`GPL-3.0-only`). The complete license text is in [LICENSE](LICENSE). The
extension combines the components below; their licenses are compatible with
GPL-3.0-only, and the copyleft DWG converter is the reason this extension is
distributed under GPL-3.0 rather than MIT.

The full license texts for the bundled runtime components are also installed in
the VSIX:

- `out/preview/webview/<revision>/cad/licenses/` — MLightCAD, data-model,
  mtext-renderer, three-renderer, fontsource and DWG converter notices.
- `out/preview/webview/<revision>/vendor/` — navigation cube,
  fflate, Lucide and VS Code Codicons notices.
- `out/preview/pdfjs/LICENSE` — PDF.js.
- `out/preview/pdfjs/LICENSE-MLightCAD` — MLightCAD PDF inspection routines.
- `out/preview/pdfjs/LICENSE-OpenType` and `LICENSE-Arimo` — OpenType.js and Arimo for PDF text sizing.

## Runtime components

| Component | Version / source | License |
| --- | --- | --- |
| MLightCAD `@mlightcad/cad-simple-viewer` | fork `MaestroFusion360/mlightcad` commit `4e2c380d11b2b97282a4b333847002f409fc77a9`, local tarball | MIT |
| MLightCAD `@mlightcad/cad-svg-plugin` | same fork commit, local tarball | MIT |
| MLightCAD headless `cad-pdf-plugin` routines | same fork commit, local tarball | MIT |
| MLightCAD `@mlightcad/three-renderer` | same fork commit, local tarball | MIT |
| MLightCAD `@mlightcad/data-model` | 1.16.16 (npm) | MIT |
| MLightCAD `@mlightcad/mtext-renderer` | 0.13.13 (npm) | MIT |
| MLightCAD `@mlightcad/mtext-parser` | 1.5.8 (npm) | MIT |
| `@mlightcad/libredwg-converter` | 3.16.16 (npm), source: https://github.com/mlightcad/realdwg-web | GPL-3.0 |
| `@mlightcad/libredwg-web` | 0.9.10 (npm), source: https://github.com/mlightcad/libredwg-web | GPL-3.0 |
| Three.js and Three.js addons (`OrbitControls`, `STLLoader`, NURBS helpers) | 0.186.1 (npm) | MIT |
| `threejs-navigationcube` | 1.0.0, bundled copy | MIT |
| `fflate` (ZIP reader for MiniCAD `.cnc` archives) | 0.8.2 | MIT |
| Lucide icons | recipe editor SVG icons | ISC, with Feather-derived MIT notice |
| VS Code Codicons | 0.0.46-24, https://github.com/microsoft/vscode-codicons | CC-BY-4.0 (font), MIT (stylesheet) |
| PDF.js (`pdfjs-dist`) | 6.5.438 | Apache-2.0 |
| OpenType.js (`opentype.js`) | 2.0.0 | MIT |
| Arimo fonts (`@fontsource/arimo`) | 5.3.0 | SIL Open Font License 1.1 |
| OCCT / `occt-wasm` | 5.32.1 | MIT, LGPL-2.1 with the OCCT exception and RapidJSON notices in `out/afr/` |

## Build-time components

The VSIX is built with TypeScript, esbuild, `@vscode/vsce`, Prettier, ESLint
and `@vscode/test-electron`. These tools are not part of the runtime bundle.

## GPL-3.0 corresponding source

The corresponding source for the GPL-3.0 components is available from the
upstream repositories above. The fork used for the MLightCAD packages is
published at:

- https://github.com/MaestroFusion360/mlightcad/tree/4e2c380d11b2b97282a4b333847002f409fc77a9

The complete source of this extension, including the exact MLightCAD tarballs
and the commands used to produce them, is in this repository. See
[SOURCE.md](SOURCE.md).
