The build takes [Three.js](https://github.com/mrdoob/three.js), OrbitControls and STLLoader from the pinned `three` package. Its MIT license is included in `cad/licenses/three` in the built preview assets.

The STEP preview shares the pinned `occt-wasm` binary with scene evaluation and AFR. The build installs its license texts and source instructions in `out/afr/`.

The build copies PDF.js and its license from the pinned `pdfjs-dist` package. The [PDF.js source](https://github.com/mozilla/pdf.js) is available upstream.

The preview toolbar uses [VS Code Codicons](https://github.com/microsoft/vscode-codicons) 0.0.46-24 (font 1.15, CC-BY-4.0). Its font, stylesheet and licenses are in [codicons](codicons). The recipe editor icons are from [Lucide](https://lucide.dev/icons/). See [LICENSE-lucide.txt](LICENSE-lucide.txt) for the ISC license and the MIT notice for the Feather-derived icons.

The build bundles the [MLightCAD](https://github.com/mlightcad/mlightcad) DXF/DWG viewer and SVG exporter with their dependencies, licenses and the [Arimo](https://github.com/googlefonts/arimo) fallback fonts. The packages come from the local fork [MaestroFusion360/mlightcad](https://github.com/MaestroFusion360/mlightcad/tree/4e2c380d11b2b97282a4b333847002f409fc77a9) tarballs under `vendor/mlightcad`. DWG parsing uses the optional [LibreDWG converter](https://github.com/mlightcad/realdwg-web), which is GPL-3.0; its worker and WASM are bundled locally in `cad/libredwg-parser-worker.js` and `cad/libredwg-web.wasm`. The DXF preview reads `drawing.dxf` from MiniCAD CNC archives using the ZIP reader from [fflate 0.8.2](https://github.com/101arrowz/fflate/tree/v0.8.2) ([MIT license](dxf/LICENSE-fflate.txt)).

The 3D model and NC orientation cube is [threejs-navigationcube 1.0.0](https://github.com/TheVedantDesai/threejs-navigationcube). Its [MIT license](navigation-cube/LICENSE) is included. The module imports the extension's bundled Three.js.
