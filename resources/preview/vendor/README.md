The Three.js build and OrbitControls are from the STEP viewer in [network_folder_notifier](https://github.com/MaestroFusion360/network_folder_notifier/tree/main/static/step-viewer). The distribution preserves the [Three.js MIT license](three/LICENSE.txt) and links to the [Three.js source](https://github.com/mrdoob/three.js).

STLLoader is from [Three.js r185](https://github.com/mrdoob/three.js/blob/r185/examples/jsm/loaders/STLLoader.js). It imports the bundled Three.js and checks the binary facet count before allocating buffers.

The OCCT WASM and loader are from the same STEP viewer. The [occt-import-js source](https://github.com/kovacsv/occt-import-js) and [Open CASCADE Technology source](https://github.com/Open-Cascade-SAS/OCCT) are available upstream. Their accompanying license texts are in [occt](occt).

The build copies PDF.js and its license from the pinned `pdfjs-dist` package. The [PDF.js source](https://github.com/mozilla/pdf.js) is available upstream.

The inline toolbar paths are from [Lucide](https://lucide.dev/icons/). See [LICENSE-lucide.txt](LICENSE-lucide.txt) for the ISC license and the MIT notice for the Feather-derived icons.

The build bundles the [MLightCAD](https://github.com/mlightcad/mlightcad) DXF viewer and SVG exporter with their dependencies, licenses and the [Arimo](https://github.com/googlefonts/arimo) fallback fonts. The DXF preview reads `drawing.dxf` from MiniCAD CNC archives using the ZIP reader from [fflate 0.8.2](https://github.com/101arrowz/fflate/tree/v0.8.2) ([MIT license](dxf/LICENSE-fflate.txt)).

The 3D model and NC orientation cube is [threejs-navigationcube 1.0.0](https://github.com/TheVedantDesai/threejs-navigationcube). Its [MIT license](navigation-cube/LICENSE) is included. The module imports the extension's bundled Three.js.
