export {
    AcApDocManager,
    AcApOpenViewMode,
    AcApSettingManager,
    AcEdOpenMode,
    AcEdViewMode,
    layoutBackgroundColorFromRgb,
} from '@mlightcad/cad-simple-viewer';
export { FontManager } from '@mlightcad/mtext-renderer';

export async function svgExportEngine() {
    return import('@mlightcad/cad-svg-plugin');
}
