#!/usr/bin/env bash
set -euo pipefail

vsix="${1:?Usage: bash scripts/verify-vsix.sh path/to/extension.vsix}"
entries="$(unzip -Z1 "$vsix")"
preview=extension/out/preview
revision="$(unzip -p "$vsix" "$preview/webview-revision")"
if [[ ! "$revision" =~ ^[a-f0-9]{16}$ ]]; then
    printf 'Invalid preview revision: %s\n' "$revision" >&2
    exit 1
fi

require_entry() {
    if ! grep -Fxq "$1" <<< "$entries"; then
        printf 'Missing VSIX entry: %s\n' "$1" >&2
        exit 1
    fi
}

for font in lc_opengost-ar.lff lc_opengost-br.lff OFL.txt; do
    require_entry "extension/resources/fonts/$font"
done
if grep -Eiq '/gost_[ab]u\.shx$' <<< "$entries"; then
    echo "Local KOMPAS fonts must stay outside the VSIX" >&2
    exit 1
fi
require_entry extension/out/extension.js
require_entry extension/out/preview/traceWorker.js
require_entry extension/out/preview/camSession.js
require_entry extension/out/preview/camExport.js
require_entry extension/out/recipe-editor/app.js
require_entry extension/resources/recipe-editor/drawing-editor/native/recipe-drawing.mjs
require_entry extension/package.nls.ru.json
if ! grep -Eq '^extension/out/recipe-editor/chunks/.+\.js$' <<< "$entries"; then
    printf 'Missing Recipe Editor chunks in VSIX\n' >&2
    exit 1
fi

assets="$preview/webview/$revision"
for sample in bearing-housing.json plate.dxf plate.cam.json plate.cnc fusion_sample.cnc plate.pdf fusion_sample.step; do
    require_entry "extension/examples/$sample"
done
for image in scene-bearing-seat drawing-editor scene-editor fusion-detail pdf dxf step cnc dxf-detail step-detail; do
    require_entry "extension/resources/assets/$image.png"
done
require_entry extension/out/startPage.js
require_entry extension/docs/commands.md

for file in viewer.js viewer.css editor-tokens.css cnc-viewer.js cam-panel.js cam-panel-layout.js cam-stock-menu.js \
    cam-operation-list.js cam-parameters.js cam-project.js cam-selection.js geometry.js preview-worker.js three-view.js cad/cad.js \
    cad/dwg-to-dxf.mjs cad/libredwg-parser-worker.js cad/libredwg-web.wasm \
    vendor/occt/occt-import-js.wasm vendor/codicons/codicon.css \
    vendor/codicons/codicon.ttf vendor/codicons/LICENSE vendor/codicons/LICENSE-CODE; do
    require_entry "$assets/$file"
done
require_entry "$preview/pdfjs/pdf.min.mjs"
require_entry "$preview/pdfjs/pdf.worker.min.mjs"
require_entry "$preview/pdfjs/inspect.mjs"
require_entry "$preview/pdfjs/LICENSE-MLightCAD"
require_entry "$preview/pdfjs/LICENSE-OpenType"
require_entry "$preview/pdfjs/LICENSE-Arimo"
require_entry "$preview/pdfjs/arimo-latin-400-normal.woff"
require_entry "$preview/pdfjs/arimo-cyrillic-400-normal.woff"
