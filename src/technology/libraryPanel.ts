import { monitor } from '../runtime/diagnostics';
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { t } from '../core/localization';
import { message, record } from '../core/model';
import { resolvePreviewAssets } from '../preview/editor/previewAssets';

export async function openToolLibrary(
    context: vscode.ExtensionContext,
    state: () => Promise<unknown>,
    edit: (request: Record<string, unknown>) => Promise<unknown>,
    disposed: () => void,
) {
    const assets = await resolvePreviewAssets(context.extensionUri.fsPath);
    if (!assets) throw Error(t('Missing compiled preview assets.'));
    const resources = vscode.Uri.joinPath(vscode.Uri.file(assets), 'tool-library');
    const panel = vscode.window.createWebviewPanel('cadcam.toolLibrary', t('Tool Library'), vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [resources],
    });
    const nonce = randomBytes(16).toString('hex');
    const uri = (name: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(resources, name));
    const labels = [
        'Tool Library',
        'Search tools',
        'Fit',
        'mm',
        'Select a tool',
        'Enter a name.',
        'Enter a positive value.',
        'Discard changes?',
        'The tool library is empty',
        'No matching tools',
        'Tool',
        'All tools',
        'Milling',
        'Turning',
        'Refresh',
        'New milling tool',
        'New turning tool',
        'Import Tool Library',
        'Export Tool Library',
        'Save Project Tool to Library',
        'Use Library Tool',
        'Copy',
        'Delete',
        'Save',
        'Discard',
        'Name',
        'Tool number',
        'Tool type',
        'Spindle direction',
        'Geometry',
        'Remove',
        'Material',
        'Strategy',
        'Source',
        'Cutting speed (m/min)',
        'Feed mode',
        'Feed (mm/tooth, mm/rev or pitch)',
        'Teeth',
        'Plunge feed per revolution (mm/rev)',
        'Maximum axial pass (mm)',
        'Maximum radial engagement (mm)',
        'Maximum helix step (mm/rev)',
        'Maximum Bore radial step (mm)',
        'Maximum total drilling depth (mm)',
        'Minimum approved helix radius (mm)',
        'Minimum approved adaptive hole diameter (mm)',
        'Select a tool or create one.',
        'No tools match.',
        'Unsaved geometry',
        'Library database',
        'Waiting for MiniCAD…',
        'Close',
        'Diameter (mm)',
        'Number of teeth',
        'Maximum feed per tooth (mm/tooth)',
        'H offset',
        'D offset',
        'Total length (mm)',
        'Flute length (mm)',
        'Body length (mm)',
        'Shank diameter (mm)',
        'Corner radius (mm)',
        'Tip diameter (mm)',
        'Tool angle (°)',
        'Tip angle (°)',
        'Taper angle (°)',
        'Thread root diameter (mm)',
        'Thread angle (°)',
        'Thread tip width (mm)',
        'Insert shape',
        'Application',
        'Nose radius (mm)',
        'Insert length (mm)',
        'Groove width (mm)',
        'Tip orientation',
        'Drill diameter (mm)',
        'Flat end mill',
        'Bull nose end mill',
        'Ball end mill',
        'Tapered ball end mill',
        'Face mill',
        'Slot mill',
        'Chamfer mill',
        'Drill',
        'Tap',
        'Thread mill',
        '80° diamond insert',
        '35° diamond insert',
        'Grooving insert',
        'Threading insert',
        'Outside diameter',
        'Inside diameter',
        'Face',
        'Clockwise',
        'Counterclockwise',
        'Schematic tool profile',
        'Per tooth',
        'Per revolution',
        'Thread pitch',
        'Current Program',
        'Saved Library',
        'T code',
        'Type',
        'Description',
        'Library ID',
        'Edit Geometry',
        'Assign from Library',
        'Save to Library',
        'Add',
        'Edit',
        'Duplicate',
        'Import',
        'Export',
        'Red cross: trace point',
        'Zoom out',
        'Fit preview',
        'Zoom in',
        'OK',
        'Cancel',
        'Tool preview',
        'Select a tool to preview',
        'Invalid tool geometry',
        'Add Tool',
        'Edit Tool',
        'Flat Mill',
        'Bull Mill',
        'Ball Mill',
        'Taper Ball Mill',
        'Face Mill',
        'Slot Mill',
        'Chamfer Mill',
        'Diamond 80',
        'Diamond 35',
        'Groove',
        'Thread',
        'New tool',
        'Tool geometry',
        'Save tool',
        'Copy to CAM project',
        'MiniCAD · Milling and turning tools',
        'Clear search',
    ];
    const translations = JSON.stringify(Object.fromEntries(labels.map((label) => [label, t(label)]))).replaceAll(
        '<',
        '\\u003c',
    );
    panel.webview.html = `<!DOCTYPE html><html lang="${vscode.env.language.startsWith('ru') ? 'ru' : 'en'}" data-ui-profile="library"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${panel.webview.cspSource}; style-src ${panel.webview.cspSource}; img-src ${panel.webview.cspSource};"><link rel="stylesheet" href="${uri('library.css')}"><title>Tool Library</title></head><body><main id="root"></main><script nonce="${nonce}" type="application/json" id="translations">${translations}</script><script nonce="${nonce}" type="module" src="${uri('library.js')}"></script></body></html>`;
    let busy = false;
    let closed = false;
    panel.webview.onDidReceiveMessage(
        async (request: unknown) => {
            if (closed || busy || !record(request) || typeof request.action !== 'string') return;
            busy = true;
            const finish = monitor((event) => panel.webview.postMessage(event), 'Tool Library · ' + request.action);
            try {
                const value = request.action === 'ready' ? await state() : await edit(request);
                if (!closed) await panel.webview.postMessage({ type: 'state', value });
            } catch (error) {
                finish(error);
                if (!closed) await panel.webview.postMessage({ type: 'error', message: message(error) });
            } finally {
                finish();
                busy = false;
            }
        },
        undefined,
        context.subscriptions,
    );
    panel.onDidDispose(
        () => {
            closed = true;
            disposed();
        },
        undefined,
        context.subscriptions,
    );
    return panel;
}
