const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { resolvePreviewAssets } = require('../out/preview/editor/previewAssets');

async function importPreviewModule(file) {
    const assets = await resolvePreviewAssets(path.resolve(__dirname, '..'));
    if (!assets) throw new Error('Missing compiled preview assets');
    return import(pathToFileURL(path.join(assets, file)).href);
}

module.exports = { importPreviewModule };
