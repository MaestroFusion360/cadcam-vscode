# Source and reproducible builds

Copyright (C) 2026 MaestroFusion360.

CAD/CAM Tools is licensed under GPL-3.0-only. The corresponding source is this
repository, plus the third-party sources listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## MLightCAD fork

The preview uses local tarballs built from the fork at commit
`4e2c380d11b2b97282a4b333847002f409fc77a9`:

https://github.com/MaestroFusion360/mlightcad/tree/4e2c380d11b2b97282a4b333847002f409fc77a9

The fork packages and rebuild instructions are in
[vendor/mlightcad/README.md](vendor/mlightcad/README.md).
The tarballs are committed under `vendor/mlightcad/` and pinned by `file:`
dependencies and `package-lock.json`.

## GPL-3.0 DWG converter

DWG support uses:

- `@mlightcad/libredwg-converter` 3.16.16 — https://github.com/mlightcad/realdwg-web
- `@mlightcad/libredwg-web` 0.9.10 — https://github.com/mlightcad/libredwg-web

The converter's GPL-3.0 license text is copied into the VSIX at
`out/preview/webview/<revision>/cad/licenses/@mlightcad/libredwg-converter/LICENSE`.

## Build

Requirements: Node.js 22.13 or newer, npm 10 or newer, and network access only for
the first install.

```bash
npm ci
npm run package
```

`npm run package` runs `vscode:prepublish`, which clears the generated
`out/` directory and runs `npm run compile`. That command runs `tsc` and
`scripts/prepare-preview.cjs`. The preview script bundles the pinned packages,
copies the DWG worker/WASM and PDF.js assets, and writes `out/preview`.
The build compiles the browser TypeScript modules in `src/preview/webview` and
the Tool Library frontend in `src/toolLibrary`, and bundles the PDF worker in
`src/preview/pdf`. Host-side preview modules are grouped in
`src/preview/cam`, `src/preview/editor`, `src/preview/trace` and `src/preview/pdf`.
All five WebViews build their CSS from the common UI kit in
`src/shared/ui/styles`. The profile entry points preserve the existing
compact editor, preview toolbar and library variants, while sharing the
foundation, form controls and component styles. CAD editor CSS is emitted
alongside its JS in `out/recipe-editor`; the preview, optional CAM and library
CSS bundles are emitted in the revisioned preview assets. The script also
copies static assets from `resources/preview/vendor`,
including the local Codicons CSS, font and licenses.
Engineering Preview and the Drawing and Scene editors resolve their
shared assets using the same revision marker.
`vsce` then packages `out/` and the root notices/licenses. The generated
`out/preview/webview-revision` ties the webview HTML to the exact assets for the
build.

To verify a produced VSIX with Bash and UnZip:

```bash
version="$(node -p "require('./package.json').version")"
bash scripts/verify-vsix.sh "dist/cadcam-vscode-${version}.vsix"
```

CI verifies the VSIX before uploading it. Push the release commit to main first,
then push its matching version tag. The release workflow waits for the successful
main push run for that exact commit, downloads its VSIX and verifies it again
before publication. CI artifacts are retained for 14 days.
