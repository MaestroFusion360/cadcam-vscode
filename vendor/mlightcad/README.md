# MLightCAD fork packages

These are local npm tarballs built from the MLightCAD fork at commit
`4e2c380d11b2b97282a4b333847002f409fc77a9`:

https://github.com/MaestroFusion360/mlightcad/tree/4e2c380d11b2b97282a4b333847002f409fc77a9

They are installed by `package.json` with `file:` dependencies. Nothing is
published to npm. The tarballs are build inputs and are excluded from the VSIX.

## Rebuild

```bash
git clone https://github.com/MaestroFusion360/mlightcad.git
cd mlightcad
git checkout 4e2c380d11b2b97282a4b333847002f409fc77a9
pnpm install --frozen-lockfile
pnpm --filter @mlightcad/three-renderer build
pnpm --filter @mlightcad/cad-simple-viewer clean
pnpm --filter @mlightcad/cad-simple-viewer build
pnpm --filter @mlightcad/cad-svg-plugin build
pnpm pack --filter @mlightcad/three-renderer --pack-destination <repo>/vendor/mlightcad
pnpm pack --filter @mlightcad/cad-simple-viewer --pack-destination <repo>/vendor/mlightcad
pnpm pack --filter @mlightcad/cad-svg-plugin --pack-destination <repo>/vendor/mlightcad
```

The viewer tarballs used by this repository are:

```text
fa1e9844b58568cc8114e38d33d01c5b2cdf5d40a7b00cb442fcad3d0d421b6c  mlightcad-cad-simple-viewer-1.8.2.tgz
e91579b282c6d5bcc4bc4f06ef0663d4e374bff6d93ec8c8280b29587bf7f5eb  mlightcad-cad-svg-plugin-1.8.2.tgz
ddddd3d4074f06064b9ebc5bded1d79a740fde0e97db5c5cba1edbbff5a01905  mlightcad-three-renderer-1.8.2.tgz
```

## Headless PDF plugin

`mlightcad-cad-pdf-plugin-headless-1.8.2.tgz` is built from the same commit
using the vector, text, shape conversion and dimension-recognition modules of
`packages/cad-pdf-plugin`. It includes the upstream MIT license. The agent
uses these routines with the extension's existing PDF.js build.

From the CAD/CAM Tools checkout:

```bash
node scripts/stage-pdf-plugin.cjs /path/to/mlightcad
npm pack ./tmp/mlightcad-pdf-headless --pack-destination vendor/mlightcad
```
