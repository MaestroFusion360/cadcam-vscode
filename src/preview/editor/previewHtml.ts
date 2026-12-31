import { camTranslations } from './camLabels';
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
    const camLabelsAttribute = drawingArchive ? ` data-cam-labels="${escape(JSON.stringify(camTranslations()))}"` : '';
    return `<!DOCTYPE html>
<html lang="${escape(vscode.env.language)}" data-ui-profile="preview">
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
    data-section="${label('Section')}" data-section-axis="${label('Section axis')}" data-section-position="${label('Position (mm)')}" data-flip-section="${label('Reverse section')}" data-mm="${label('mm')}"
    data-tool="${label('Tool')}" data-tool-library="${label('Tool Library')}" data-auto-tool="${label('Auto')}" data-choose-tool="${label('Choose tool…')}" data-no-tools="${label('No matching tools')}"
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
        ${
            drawingArchive
                ? `<div class="group">
            <button type="button" class="icon" id="cnc-tool" aria-label="${label('Show tool')}" title="${label('Show tool')}" aria-pressed="false" disabled>
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true">
                    <ellipse cx="12" cy="3" rx="6" ry="2"/>
                    <path d="M6 3V9A6 2 0 0 0 18 9V3 M9 11V23H15V11 M9 16L15 12 M9 21L15 17 M13 23L15 22"/>
                </svg>
            </button>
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
            <span id="active-tool" title="${label('Active tool')}">${label('Tool')}: <output id="trace-tool" for="trace-position" aria-live="off"></output></span>
        </div>
    </div>`
            : ''
    }
    <script type="module" src="${uri('viewer.js')}"></script>
</body>
</html>`;
}
