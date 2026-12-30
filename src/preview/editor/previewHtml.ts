import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../../core/localization';
import { PreviewFormat } from './previewFormats';
import { NativeApp } from './previewLaunch';

function escape(value: string) {
    return value.replace(
        /[&<>"']/g,
        (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
    );
}

export function previewHtml(
    webview: vscode.Webview,
    assets: vscode.Uri,
    pdf: vscode.Uri,
    document: { uri: vscode.Uri; format: PreviewFormat },
    nativeApp?: NativeApp,
    drawingFonts = '',
) {
    const source = webview.cspSource;
    const uri = (name: string) => escape(webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString());
    const pdfUri = (name: string) => escape(webview.asWebviewUri(vscode.Uri.joinPath(pdf, name)).toString());
    const label = (text: string) => escape(t(text));
    const iconButton = (id: string, text: string, icon: string, disabled = false, hidden = false) =>
        `<button type="button" class="icon" id="${id}" aria-label="${label(text)}" title="${label(text)}"${disabled ? ' disabled' : ''}${hidden ? ' hidden' : ''}><span class="codicon codicon-${icon}" aria-hidden="true"></span></button>`;
    const { format } = document;
    // The DWG converter evaluates generated JavaScript inside its parser worker.
    const dwg = path.extname(document.uri.fsPath).toLowerCase() === '.dwg';
    const evaluation =
        dwg || format === 'step' ? "'unsafe-eval' 'wasm-unsafe-eval'" : format === 'pdf' ? "'wasm-unsafe-eval'" : '';
    // MLightCAD creates local style elements and sets styles on its controls at runtime.
    const styles = format === 'drawing' ? `${source} 'unsafe-inline'` : source;
    const canOpen = format === 'nc';
    const drawingArchive = format === 'drawing' && path.extname(document.uri.fsPath).toLowerCase() === '.cnc';
    const nativeLabel = nativeApp === 'egp' ? 'Open in EGP' : 'Open in MiniCAD';
    const camLabels: Record<string, string> = {
        'param.tool': label('Tool'),
        'group.tool': label('Tool'),
        'group.cutting': label('Cutting data'),
        'group.depths': label('Depths'),
        'group.strategy': label('Strategy'),
        'group.other': label('Parameters'),
        'kind.contour': label('Contour milling'),
        'kind.pocket': label('Pocket milling'),
        'kind.adaptive': label('Adaptive clearing'),
        'kind.engrave': label('Engraving'),
        'kind.drilling': label('Drilling'),
        'kind.face': label('Face milling'),
        'kind.bore': label('Bore milling'),
        'kind.threadmill': label('Thread milling'),
        'kind.cutting': label('Laser cutting'),
        'kind.turn_face': label('Lathe facing'),
        'kind.turn_rough': label('Lathe roughing'),
        'kind.turn_finish': label('Lathe finishing'),
        'kind.turn_groove': label('Lathe grooving'),
        'kind.turn_bore': label('Lathe boring'),
        'kind.turn_thread': label('Lathe threading'),
        'kind.turn_drilling': label('Lathe drilling'),
        'param.diameter': label('Diameter (mm)'),
        'param.kerfWidth': label('Kerf width (mm)'),
        'param.boreDiameter': label('Finished diameter (mm)'),
        'param.majorDiameter': label('Major diameter (mm)'),
        'param.minorDiameter': label('Minor diameter (mm)'),
        'param.pitch': label('Pitch (mm)'),
        'param.threadPitch': label('Thread pitch (mm)'),
        'param.spindleSpeed': label('Spindle speed (rpm)'),
        'param.surfaceSpeed': label('Surface speed (m/min)'),
        'param.cuttingFeed': label('Cutting feed (mm/min)'),
        'param.plungeFeed': label('Plunge feed (mm/min)'),
        'param.feedRev': label('Feed (mm/rev)'),
        'param.feedMin': label('Feed (mm/min)'),
        'param.coolant': label('Use coolant?'),
        'param.maxRpm': label('Maximum spindle speed (rpm)'),
        'param.dwell': label('Dwell (ms)'),
        'param.top': label('Top Z (mm)'),
        'param.bottom': label('Bottom Z (mm)'),
        'param.safe': label('Safe Z (mm)'),
        'param.retract': label('R plane (mm)'),
        'param.clearance': label('Approach clearance (mm)'),
        'param.stepdown': label('Maximum depth per pass (mm)'),
        'param.peckDepth': label('Peck depth (mm)'),
        'param.drillDepth': label('Axial depth (mm)'),
        'param.helixStep': label('Helical step (mm)'),
        'param.faceZ': label('Facing target Z (mm)'),
        'param.threadStartZ': label('Thread start Z (mm)'),
        'param.threadEndZ': label('Thread end Z (mm)'),
        'param.threadDepth': label('Total thread depth (mm)'),
        'param.threadFirstDepth': label('First thread pass depth (mm)'),
        'param.threadMinDepth': label('Min. thread pass depth (mm)'),
        'param.axialPassDepth': label('Axial pass depth (mm)'),
        'param.radialPassDepth': label('Radial pass depth (mm)'),
        'param.radialStep': label('Radial step (mm)'),
        'param.stepover': label('Stepover (mm)'),
        'param.stockXY': label('XY stock allowance (mm)'),
        'param.overrun': label('Overrun (mm)'),
        'param.stockZ': label('Axial stock allowance (mm)'),
        'param.optimalLoad': label('Adaptive load (mm)'),
        'param.tolerance': label('Tolerance (mm)'),
        'param.minCuttingRadius': label('Minimum cutting radius (mm, 0 to disable)'),
        'param.leadEnabled': label('Lead-in and lead-out'),
        'param.entryMethod': label('Entry method'),
        'param.rampAngle': label('Ramp angle (°)'),
        'param.helixDiameter': label('Helix diameter (mm)'),
        'param.helixPitch': label('Helix pitch (mm/rev)'),
        'param.helixDirection': label('Helix direction'),
        'param.keepToolDown': label('Keep the tool down between passes?'),
        'param.passes': label('Radial passes'),
        'param.leadRadius': label('Thread lead radius (mm)'),
        'param.leadToCenter': label('Lead to the bore centre?'),
        'param.internal': label('Internal thread'),
        'param.threadFinishPasses': label('Thread finish passes (1–99)'),
        'param.finishRough': label('Include final roughing pass?'),
        'param.finishBore': label('Include a finishing bore pass?'),
        'param.reverseFinish': label('Finish from the rear towards the front?'),
        'param.allowance': label('Radial stock allowance (mm)'),
        'param.axialAllowance': label('Axial stock allowance (mm)'),
    };
    const projectLabels: Record<string, string> = {
        'Select operation {0}': t('Select operation {0}'),
        'Parameters for {0}': t('Parameters for {0}'),
        'Checked operations: {0}': t('Checked operations: {0}'),
        'Stock: through {0}, including earlier operations.': t('Stock: through {0}, including earlier operations.'),
        'Stock: all operations on the active sheet.': t('Stock: all operations on the active sheet.'),
        'Check operations on one sheet for stock removal.': t('Check operations on one sheet for stock removal.'),
        'Calculate stock': t('Calculate stock'),
        Close: t('Close'),
        'More actions': t('More actions'),
        'Drag to reorder': t('Drag to reorder'),
        Refresh: t('Refresh'),
        Postprocess: t('Postprocess'),
        'Clear selection': t('Clear selection'),
        'Hide stock': t('Hide stock'),
        Stock: t('Stock'),
        Display: t('Display'),
        Parameters: t('Parameters'),
        Tool: t('Tool'),
        mm: t('mm'),
        Milling: t('Milling'),
        Turning: t('Turning'),
        'Laser cutting': t('Laser cutting'),
        'Flat end mill': t('Flat end mill'),
        'Bull nose end mill': t('Bull nose end mill'),
        'Ball end mill': t('Ball end mill'),
        'Tapered ball end mill': t('Tapered ball end mill'),
        'Face mill': t('Face mill'),
        'Slot mill': t('Slot mill'),
        'Chamfer mill': t('Chamfer mill'),
        Drill: t('Drill'),
        Tap: t('Tap'),
        'Thread mill': t('Thread mill'),
        '80° diamond insert': t('80° diamond insert'),
        '35° diamond insert': t('35° diamond insert'),
        'Grooving insert': t('Grooving insert'),
        'Threading insert': t('Threading insert'),
        'Outside diameter': t('Outside diameter'),
        'Inside diameter': t('Inside diameter'),
        Face: t('Face'),
        Clockwise: t('Clockwise'),
        Counterclockwise: t('Counterclockwise'),
        Setup: t('Setup'),
        'Project tools': t('Project tools'),
        Operations: t('Operations'),
        Machine: t('Machine'),
        'Program name': t('Program name'),
        Comment: t('Comment'),
        'Work offset': t('Work offset'),
        'Coordinate system': t('Coordinate system'),
        Postprocessor: t('Postprocessor'),
        'Stock bounds: X min/max, Y min/max, Z min/max': t('Stock bounds: X min/max, Y min/max, Z min/max'),
        'Milling cylinder: X, Y, diameter, Z min/max': t('Milling cylinder: X, Y, diameter, Z min/max'),
        'Turning stock: outer/inner diameter, length, front Z': t(
            'Turning stock: outer/inner diameter, length, front Z',
        ),
        'Laser material code': t('Laser material code'),
        'Laser thickness code': t('Laser thickness code'),
        'Laser WCS X': t('Laser WCS X'),
        'Laser WCS Y': t('Laser WCS Y'),
        'Milling tools': t('Milling tools'),
        'Turning tools': t('Turning tools'),
        'Add tool': t('Add tool'),
        'Add from library': t('Add from library'),
        'Save to library': t('Save to library'),
        'Remove tool': t('Remove tool'),
        'Tool number': t('Tool number'),
        'Tool name': t('Tool name'),
        'Tool type': t('Tool type'),
        'Spindle direction': t('Spindle direction'),
        'Diameter (mm)': t('Diameter (mm)'),
        'Length offset H': t('Length offset H'),
        'Radius offset D': t('Radius offset D'),
        'Tool angle': t('Tool angle'),
        'Tip diameter (mm)': t('Tip diameter (mm)'),
        'Total length (mm)': t('Total length (mm)'),
        'Flute length (mm)': t('Flute length (mm)'),
        'Body length (mm)': t('Body length (mm)'),
        'Shank diameter (mm)': t('Shank diameter (mm)'),
        'Corner radius (mm)': t('Corner radius (mm)'),
        'Taper angle': t('Taper angle'),
        'Tip angle': t('Tip angle'),
        'Thread root diameter (mm)': t('Thread root diameter (mm)'),
        'Thread angle': t('Thread angle'),
        'Thread tip width (mm)': t('Thread tip width (mm)'),
        'Insert shape': t('Insert shape'),
        Application: t('Application'),
        'Nose radius (mm)': t('Nose radius (mm)'),
        'Insert length (mm)': t('Insert length (mm)'),
        'Groove width (mm)': t('Groove width (mm)'),
        'Tip orientation': t('Tip orientation'),
        'Drill diameter (mm)': t('Drill diameter (mm)'),
        'numbers separated by commas': t('numbers separated by commas'),
        'Enter the required finite numbers.': t('Enter the required finite numbers.'),
        'Export Excel': t('Export Excel'),
        'Remaining stock': t('Remaining stock'),
        'Working…': t('Working…'),
        'Cancelling…': t('Cancelling…'),
        'Saving…': t('Saving…'),
        Cancelled: t('Cancelled'),
        Cancel: t('Cancel'),
        'Save As STL': t('Save As STL'),
        'Stock model saved as STL.': t('Stock model saved as STL.'),
        'Undo (Ctrl+Z)': t('Undo (Ctrl+Z)'),
        'Redo (Ctrl+Y)': t('Redo (Ctrl+Y)'),
        'Enter an unused tool number.': t('Enter an unused tool number.'),
        'Resize CAM panel': t('Resize CAM panel'),
    };
    for (const [key, value] of Object.entries(projectLabels)) camLabels['project.' + key] = value;
    const camLabelsAttribute = drawingArchive ? ` data-cam-labels="${escape(JSON.stringify(camLabels))}"` : '';
    return `<!DOCTYPE html>
<html lang="${escape(vscode.env.language)}">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${source} ${evaluation}; style-src ${styles}; connect-src ${source} blob:; img-src ${source} blob: data:; font-src ${source} blob: data:; worker-src blob: ${source};">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="${uri('vendor/codicons/codicon.css')}">
    <link rel="stylesheet" href="${uri('viewer.css')}">
    ${drawingArchive ? `<link rel="stylesheet" href="${uri('cam-panel.css')}">` : ''}
    ${
        format === 'pdf'
            ? `<link rel="stylesheet" href="${pdfUri('pdf_viewer.css')}">
    <link rel="modulepreload" href="${pdfUri('pdf.min.mjs')}">
    <link rel="modulepreload" href="${pdfUri('pdf_viewer.mjs')}">
    <link rel="preload" as="fetch" href="${pdfUri('pdf.worker.min.mjs')}" crossorigin>`
            : ''
    }
</head>
<body data-drawing-fonts="${escape(drawingFonts)}" data-format="${format}" data-pdf="${escape(webview.asWebviewUri(pdf).toString())}/"
    data-filename="${escape(path.parse(document.uri.fsPath).name)}" data-source-name="${escape(path.basename(document.uri.fsPath))}" data-can-open="${canOpen}" data-drawing-archive="${drawingArchive}"
    data-refresh="${label('Refresh')}" data-retry="${label('Retry')}" data-open-source="${label('Open Source')}"
    data-source-error="${label('Could not read the source file.')}" data-export-error="${label('Could not export the preview: {0}')}"
    data-rapid="${label('Rapid')}" data-view-cube="${label('View cube')}"
    data-kinematics-unavailable="${label('EGP kinematics profiles are unavailable. Refresh to retry.')}"
    data-loading="${label('Loading preview…')}" data-error="${label('Could not display the preview.')}"
    data-empty="${label('EGP reported no movement to display.')}" data-partial="${label('EGP returned an incomplete trajectory.')}"
    data-dxf-error="${label('Could not read the DXF drawing.')}" data-dwg-error="${label('Could not read the DWG drawing.')}"
    data-cnc-error="${label('Could not read drawing.dxf from the CNC project.')}"
    data-cam-empty="${label('This CNC project has no saved toolpaths.')}"
    data-cam-error="${label('Could not display the saved CNC toolpaths.')}"
    data-cam-all="${label('All operations')}"
    data-cam-state-current="${label('Current')}"
    data-cam-state-stale="${label('Stale')}"
    data-cam-state-missing="${label('Missing')}"
    data-cam-state-unsupported="${label('Unsupported')}"
    data-cam-edit="${label('Save CAM changes')}"
    data-cam-discard="${label('Discard CAM changes')}"
    data-cam-unsaved="${label('Unsaved CAM changes')}"
    data-cam-partial="${label('CAM preview is incomplete or contains schematic drilling cycles.')}"${camLabelsAttribute}
    data-step-error="${label('Could not read the STEP geometry.')}" data-stl-error="${label('Could not read the STL geometry.')}"
    data-pdf-empty="${label('The PDF contains no extractable text.')}"
    data-selection-error="${label('Geometry selection is not available for this preview.')}" data-select-geometry="${label('Select geometry')}"
    data-select-entity="${label('No drawable entity at this point.')}" data-add-point="${label('Add point')}"
    data-finish="${label('Finish')}" data-cancel="${label('Cancel')}" data-invalid-point="${label('Enter finite X and Y coordinates.')}"
    data-hide-errors="${label('Hide errors')}" data-show-errors="${label('Show errors')}">
    <header class="toolbar" aria-label="${label('Preview controls')}">
        <div class="group">
            ${iconButton('refresh', 'Refresh', 'refresh')}
            ${iconButton('source', 'Open Source', 'go-to-file', false, !canOpen)}
            ${nativeApp ? iconButton('open-native', nativeLabel, 'link-external', true) : ''}
        </div>
        ${
            format === 'nc'
                ? `<div class="group">
            <button type="button" class="icon" id="diagnostics" aria-label="${label('Hide errors')}" title="${label('Hide errors')}" aria-pressed="true" hidden><span class="codicon codicon-info" aria-hidden="true"></span></button>
            <span class="select"><select id="language" title="${label('Machining mode')}" aria-label="${label('Machining mode')}"><option value="auto">${label('Auto')}</option><option value="fanuc_mill">${label('Milling')}</option><option value="fanuc_turn">${label('Turning')}</option></select><span class="codicon codicon-chevron-down" aria-hidden="true"></span></span>
            <span class="select"><select id="arcType" aria-label="${label('Arc type (EGP)')}" title="${label('Arc type (EGP)')}"><option value="">${label('Auto')}</option><option value="ijk-relative">IJK REL</option><option value="ijk-absolute">IJK ABS</option><option value="radius">R</option></select><span class="codicon codicon-chevron-down" aria-hidden="true"></span></span>
            <span class="select"><select id="kinematics" aria-label="${label('Kinematics profile')}" title="${label('Kinematics profile')}" disabled><option value="">${label('Kinematics')}</option></select><span class="codicon codicon-chevron-down" aria-hidden="true"></span></span>
        </div>
        <div class="group">
            <button type="button" class="icon" id="rapid" aria-label="${label('Rapid moves (G0)')}" title="${label('Rapid moves (G0)')}" aria-pressed="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 11l8-8M8 3h5v5M2 9l4-4M7 14l4-4"/></svg></button>
            <button type="button" class="icon" id="dashed" aria-label="${label('Dashed rapid moves')}" title="${label('Dashed rapid moves')}" aria-pressed="false"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 12h4L10 4h4.5" stroke-dasharray="2.75 1.65"/></svg></button>
            <input id="feedColor" type="color" value="#347dd6" aria-label="${label('Feed color')}" title="${label('Feed color')}">
            <input id="rapidColor" type="color" value="#d98b36" aria-label="${label('Rapid color')}" title="${label('Rapid color')}">
        </div>`
                : ''
        }
        ${format === 'step' || format === 'stl' ? `<div class="group view-controls">${iconButton('wireframe', 'Wireframe', 'package', true)}</div>` : ''}
        ${format === 'drawing' ? `<details id="layers" class="layers" hidden><summary>${label('Layers')}</summary><div id="layer-list" class="layer-list"></div></details>` : ''}
        ${
            format === 'pdf'
                ? `<div id="pagination" class="group pagination" hidden>
            ${iconButton('previous', 'Previous page', 'chevron-left')}
            <input id="page" type="number" min="1" step="1" inputmode="numeric" value="1" aria-label="${label('Page')}"><span id="pages"></span>
            ${iconButton('next', 'Next page', 'chevron-right')}
        </div>`
                : ''
        }
        ${
            format === 'pdf'
                ? `<div class="group exports">
            ${iconButton('export-txt', 'Export TXT', 'file-text', true)}
            <button type="button" class="icon export-format" id="export-dxf" aria-label="${label('Export DXF')}" title="${label('Export DXF')}" disabled>DXF</button>
        </div>`
                : `<div class="group exports">
            ${iconButton('export-svg', 'Export SVG', 'file-media', true)}
            ${iconButton('export-pdf', 'Export PDF', 'file-pdf', true)}
        </div>`
        }
        ${
            drawingArchive
                ? `<div class="group"><span class="select"><select id="plane" aria-label="${label('View plane')}" title="${label('View plane')}" disabled><option value="xy" selected>XY</option><option value="xz">XZ</option><option value="yz">YZ</option></select><span class="codicon codicon-chevron-down" aria-hidden="true"></span></span></div>`
                : ''
        }
        <div class="group zoom">
            ${iconButton('plus', 'Zoom in', 'zoom-in')}
            ${iconButton('minus', 'Zoom out', 'zoom-out')}
            ${iconButton('fit', 'Fit', 'screen-full')}
        </div>
    </header>
    ${
        format === 'nc'
            ? `<div id="trace-readout" class="trace-readout" aria-label="${label('Motion values')}" role="group">
        ${['X', 'Y', 'Z', 'I', 'J', 'K', 'F'].map((axis) => `<label>${axis}: <output id="trace-${axis.toLowerCase()}" for="trace-position" aria-live="off"></output></label>`).join('')}
    </div>`
            : ''
    }
    <main id="viewport" aria-label="${label('Engineering preview')}"></main>
    ${format === 'nc' ? `<div id="diagnostics-resize" role="separator" aria-controls="status" aria-orientation="horizontal" aria-label="${label('Resize diagnostics panel')}" tabindex="0" hidden></div>` : ''}
    <pre id="status" role="status">${label('Loading preview…')}</pre>
    ${
        format === 'nc' || drawingArchive
            ? `<div id="trace-controls" hidden>
        <div class="trace-slider">
            <input type="range" id="trace-position" min="0" step="1" aria-label="${label('Trajectory position')}" title="${label('Trajectory position')}">
            <output id="trace-count" for="trace-position"></output>
            ${format === 'nc' ? `<span id="active-tool" title="${label('Active tool')}">${label('Tool')}: <output id="trace-tool" for="trace-position" aria-live="off"></output></span>` : ''}
        </div>
    </div>`
            : ''
    }
    <script type="module" src="${uri('viewer.js')}"></script>
</body>
</html>`;
}
