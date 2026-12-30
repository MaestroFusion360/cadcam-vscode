export { loadDrawingFonts } from '../../../../resources/recipe-editor/drawing-editor/geometry/font-programs.js';
export {
    AcApDocManager,
    AcApOpenViewMode,
    AcApSettingManager,
    AcEdOpenMode,
    AcEdViewMode,
    layoutBackgroundColorFromRgb,
} from '@mlightcad/cad-simple-viewer';
export { AcDbDatabaseConverterManager, AcDbFileType, AcGiMTextFlowDirection } from '@mlightcad/data-model';
export { AcDbLibreDwgConverter } from '@mlightcad/libredwg-converter';
export { FontManager } from '@mlightcad/mtext-renderer';
export { AcTrMTextRenderer } from '@mlightcad/three-renderer';

export async function svgExportEngine() {
    return import('@mlightcad/cad-svg-plugin');
}
