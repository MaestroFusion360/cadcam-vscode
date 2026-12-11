import * as path from 'node:path';
import * as vscode from 'vscode';
import { activeUri, fileKind } from './activeFile';
import { commandText } from './commandText';
import { forAgent } from './agentResult';
import {
    cancelled,
    commandApplication,
    commandIds,
    CommandPrompts,
    createCommands,
    Invocation,
    parseInvocation,
} from './commands';
import { configureApplications, settingsFor, settingsForCommand } from './configuration';
import { EngineeringPreview, supportsEngineeringPreview } from './preview/engineeringPreview';
import { previewFormat } from './preview/previewFormats';
import { setTranslator, t } from './localization';
import { EntitySelectionOptions, RecipeCancelled } from './minicad/recipePrompts';
import { PathField, RunResult, Settings, message, record, strings } from './model';
import { launchProgram, stopRunningProcesses } from './processRunner';
import { Job, execute, planJob, rawJob } from './workflow';
import { assertWithinRoots } from './destinations';
import { resolveWorkingDirectory } from './settings';
import { registerSidebar } from './sidebar';
import { RunReplay, repeatInvocation } from './runHistory';
import { savePendingScenario } from './scenarioEditor';
import { openRecipeEditor } from './recipeEditor';

let output: vscode.OutputChannel;
let engineeringPreview: EngineeringPreview;
const openFiles = new Map<string, Settings>();
const editors = new Set(['.json', '.csv', '.txt', '.html', '.svg']);

function requireTrust() {
    if (!vscode.workspace.isTrusted) {
        throw new Error(t('CAD/CAM commands require a trusted workspace.'));
    }
}

async function runMiniCadInspection(args: string[], settings: Settings, cwd: string | undefined, signal: AbortSignal) {
    const job = rawJob('minicad', args, settings, cwd);
    const result = await execute([job], settings, { signal, log: (value) => output.append(value) });
    if (result.status === 'cancelled') throw new RecipeCancelled();
    if (result.status !== 'ok') throw new Error(result.error);
    return result.steps[0]?.report;
}

async function miniCadInspect(args: string[], settings: Settings, cwd?: string) {
    return vscode.window.withProgress(
        {
            title: t('Reading MiniCAD input'),
            location: vscode.ProgressLocation.Notification,
            cancellable: true,
        },
        async (_progress, token) => {
            const controller = new AbortController();
            const subscription = token.onCancellationRequested(() => controller.abort());
            if (token.isCancellationRequested) controller.abort();
            try {
                return await runMiniCadInspection(args, settings, cwd, controller.signal);
            } finally {
                subscription.dispose();
            }
        },
    );
}

function editorHost(settings: Settings, cwd?: string) {
    return {
        inspect: (args: string[]) => miniCadInspect(args, settings, cwd),
        inspectStage: (args: string[], signal: AbortSignal) => runMiniCadInspection(args, settings, cwd, signal),
        dimensions: async (file: string, temporarySource = false) => {
            await vscode.commands.executeCommand(
                'cadcam.generateDimensions',
                { inputs: { source: file }, workspaceFolder: settings.workspaceFolder, cwd, interactive: true },
                temporarySource,
            );
        },
        workingDirectory: resolveWorkingDirectory(settings, cwd),
        workspaceFolder: settings.workspaceFolder,
    };
}

async function openResult(file: string, settings: Settings) {
    const uri = vscode.Uri.file(file);
    const kind = await vscode.workspace.fs.stat(uri);
    const extension = path.extname(file).toLowerCase();
    if (kind.type & vscode.FileType.Directory) {
        await vscode.commands.executeCommand('revealFileInOS', uri);
    } else if (supportsEngineeringPreview(uri)) {
        await engineeringPreview.open(uri, settings);
    } else if (extension === '.svg') {
        try {
            await vscode.commands.executeCommand('vscode.openWith', uri, 'imagePreview.previewEditor', {
                preview: true,
            });
        } catch {
            await vscode.window.showTextDocument(uri, { preview: true });
        }
    } else if (editors.has(extension)) {
        await vscode.window.showTextDocument(uri, { preview: true });
    } else if (extension === '.dwg' && settings.gui.minicad) {
        await launchProgram(settings.gui.minicad, [file], settings.workingDirectory);
    } else if (!(await vscode.env.openExternal(uri))) {
        throw new Error(t('Could not open {0} with the system file association.', file));
    }
}

async function pickResult(files: string[]) {
    const file =
        files.length === 1
            ? files[0]
            : (
                  await vscode.window.showQuickPick(
                      files.map((file) => ({ label: path.basename(file), description: path.dirname(file), file })),
                      { title: t('CAD/CAM results'), matchOnDescription: true },
                  )
              )?.file;
    if (!file) {
        return cancelled();
    }
    const settings = openFiles.get(file);
    if (!settings) {
        throw new Error(t('This file is not a CAD/CAM result from the current session: {0}', file));
    }
    await openResult(file, settings);
    return { status: 'ok', steps: [], files: [file] } satisfies RunResult;
}

function matches(uri: vscode.Uri, field: PathField) {
    return !field.extensions || field.extensions.includes(path.extname(uri.fsPath).slice(1).toLowerCase());
}

function escapeHtml(value: unknown) {
    return String(value).replace(
        /[&<>"']/g,
        (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
    );
}

async function showPointPicker(title: string, count: number): Promise<{ x: number; y: number }[] | null> {
    title = t(title);
    const panel = vscode.window.createWebviewPanel('cadcam.pointPicker', title, vscode.ViewColumn.Active, {
        enableScripts: true,
    });
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))]
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>html,body{height:100%;margin:0}body{overflow:hidden;background:var(--vscode-editor-background);color:var(--vscode-foreground);font-family:var(--vscode-font-family)}#sheet{display:block;width:100%;height:100%;cursor:crosshair}header{position:absolute;left:12px;right:12px;top:10px;display:flex;gap:8px;align-items:center;padding:8px;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));border-radius:6px}input{width:9ch}button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}</style>
</head><body><canvas id="sheet"></canvas><header><strong>${escapeHtml(title)}</strong><span id="count"></span><input id="x" type="number" step="any" placeholder="X" required aria-label="X"><input id="y" type="number" step="any" placeholder="Y" required aria-label="Y"><button id="add">${t('Add point')}</button><button id="finish" class="primary" disabled>${t('Finish')}</button><button id="cancel">${t('Cancel')}</button></header>
<script nonce="${nonce}">const vscode=acquireVsCodeApi(),canvas=document.getElementById('sheet'),ctx=canvas.getContext('2d'),points=[],max=${count};const scale=4;
function resize(){const r=canvas.getBoundingClientRect(),d=devicePixelRatio||1;canvas.width=r.width*d;canvas.height=r.height*d;ctx.setTransform(d,0,0,d,0,0);draw()}function world(event){const r=canvas.getBoundingClientRect();return{x:(event.clientX-r.left-r.width/2)/scale,y:-(event.clientY-r.top-r.height/2)/scale}}
function draw(){const r=canvas.getBoundingClientRect(),w=r.width,h=r.height;ctx.clearRect(0,0,w,h);ctx.strokeStyle=getComputedStyle(document.body).getPropertyValue('--vscode-panel-border')||'#555';ctx.lineWidth=1;ctx.beginPath();for(let x=w/2% (10*scale);x<w;x+=10*scale){ctx.moveTo(x,0);ctx.lineTo(x,h)}for(let y=h/2%(10*scale);y<h;y+=10*scale){ctx.moveTo(0,y);ctx.lineTo(w,y)}ctx.stroke();ctx.strokeStyle=getComputedStyle(document.body).getPropertyValue('--vscode-focusBorder')||'#0a84ff';ctx.beginPath();ctx.moveTo(0,h/2);ctx.lineTo(w,h/2);ctx.moveTo(w/2,0);ctx.lineTo(w/2,h);ctx.stroke();ctx.fillStyle=getComputedStyle(document.body).getPropertyValue('--vscode-charts-orange')||'#f90';if(points.length>1){ctx.beginPath();for(const [i,p] of points.entries()){const px=w/2+p.x*scale,py=h/2-p.y*scale;i?ctx.lineTo(px,py):ctx.moveTo(px,py)}ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=2;ctx.stroke()}for(const p of points){ctx.beginPath();ctx.arc(w/2+p.x*scale,h/2-p.y*scale,4,0,Math.PI*2);ctx.fill()}}
const counter=document.getElementById('count'),confirm=document.getElementById('finish'),x=document.getElementById('x'),y=document.getElementById('y');
function update(){counter.textContent=max?points.length+' / '+max:String(points.length);confirm.disabled=max?points.length!==max:points.length<2}
function add(p){if(max&&points.length>=max)return;points.push(p);update();draw();if(max&&points.length>=max)vscode.postMessage({type:'done',points})}
function addInput(){if(Number.isFinite(x.valueAsNumber)&&Number.isFinite(y.valueAsNumber))add({x:x.valueAsNumber,y:y.valueAsNumber});else (x.value ? y : x).reportValidity()}
function cancel(){vscode.postMessage({type:'cancel'})}
canvas.addEventListener('click',e=>add(world(e)));
document.getElementById('add').addEventListener('click',addInput);
confirm.addEventListener('click',()=>vscode.postMessage({type:'done',points}));
document.getElementById('cancel').addEventListener('click',cancel);
addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();cancel()}else if(e.key==='Enter'&&(e.target===x||e.target===y)){e.preventDefault();addInput()}});
addEventListener('resize',resize);update();resize();</script></body></html>`;
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value: { x: number; y: number }[] | null, close = true) => {
            if (settled) return;
            settled = true;
            subscription.dispose();
            if (close) panel.dispose();
            resolve(value);
        };
        const subscription = panel.webview.onDidReceiveMessage((request: unknown) => {
            if (!record(request)) return;
            if (request.type === 'cancel') finish(null);
            if (request.type === 'done' && Array.isArray(request.points)) {
                const points = request.points.filter(
                    (point): point is { x: number; y: number } =>
                        record(point) && Number.isFinite(point.x) && Number.isFinite(point.y),
                );
                if (
                    (count > 0 ? request.points.length === count : request.points.length >= 2) &&
                    points.length === request.points.length
                ) {
                    finish(points);
                }
            }
        });
        panel.onDidDispose(() => finish(null, false));
        panel.webview.html = html;
    });
}

async function showDrawingInspector(source: string, report: unknown) {
    const panel = vscode.window.createWebviewPanel(
        'cadcam.drawingInspector',
        t('Drawing properties'),
        vscode.ViewColumn.Beside,
        { enableScripts: true },
    );
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))]
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
    const data = record(report) ? report : {};
    const layers = Array.isArray(data.layers) ? data.layers.filter(record) : [];
    const contours = Array.isArray(data.contour_details) ? data.contour_details.filter(record) : [];
    const layerRows = layers
        .map(
            (layer) =>
                `<tr><td>${escapeHtml(layer.name)}</td><td>${escapeHtml(layer.count)}</td><td>${escapeHtml(
                    record(layer.types) ? Object.keys(layer.types).join(', ') : '',
                )}</td><td>${layer.visible === false ? t('No') : t('Yes')}</td><td>${
                    layer.locked === true ? t('Yes') : t('No')
                }</td></tr>`,
        )
        .join('');
    const contourRows = contours
        .map(
            (contour) =>
                `<tr><td>${escapeHtml(contour.layer)}</td><td>${contour.closed === true ? t('Yes') : t('No')}</td><td>${escapeHtml(
                    typeof contour.area === 'number' ? contour.area.toFixed(3) : '',
                )}</td><td>${escapeHtml(
                    Array.isArray(contour.bbox)
                        ? contour.bbox.map((value) => Number(value).toFixed(3)).join(' / ')
                        : '',
                )}</td></tr>`,
        )
        .join('');
    panel.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>body{font-family:var(--vscode-font-family);padding:16px;color:var(--vscode-foreground)}table{border-collapse:collapse;width:100%;margin:12px 0 24px}th,td{border:1px solid var(--vscode-panel-border);padding:4px 6px;text-align:left;vertical-align:top}th{font-weight:600}button{margin-right:8px}</style>
</head><body><h1>${t('Drawing properties')}</h1><p>${escapeHtml(source)}</p>
<p><button id="save">${t('Save JSON…')}</button></p>
<h2>${t('Layers')}</h2><table><thead><tr><th>${t('Layer')}</th><th>${t('Entities')}</th><th>${t(
        'Types',
    )}</th><th>${t('Visible')}</th><th>${t('Locked')}</th></tr></thead><tbody>${
        layerRows || `<tr><td colspan="5">${t('No layers reported.')}</td></tr>`
    }</tbody></table>
<h2>${t('Contours')}</h2><table><thead><tr><th>${t('Layer')}</th><th>${t(
        'Closed',
    )}</th><th>${t('Area')}</th><th>${t('Bounds')}</th></tr></thead><tbody>${
        contourRows || `<tr><td colspan="4">${t('No contours reported.')}</td></tr>`
    }</tbody></table>
<script nonce="${nonce}">const vscode=acquireVsCodeApi();document.getElementById('save').addEventListener('click',()=>vscode.postMessage({type:'save'}));</script>
</body></html>`;
    const subscription = panel.webview.onDidReceiveMessage(async (request: unknown) => {
        if (!record(request) || request.type !== 'save') return;
        const target = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(path.join(path.dirname(source), 'drawing-report.json')),
            filters: { JSON: ['json'] },
        });
        if (!target) return;
        try {
            await vscode.workspace.fs.writeFile(
                target,
                new TextEncoder().encode(`${JSON.stringify(report, null, 2)}\n`),
            );
        } catch (error) {
            showError(error, true);
        }
    });
    panel.onDidDispose(() => subscription.dispose());
}

async function showSceneInspector(source: string, report: unknown) {
    const panel = vscode.window.createWebviewPanel(
        'cadcam.sceneInspector',
        t('3D model properties'),
        vscode.ViewColumn.Beside,
        { enableScripts: true },
    );
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))]
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
    const data = record(report) ? report : {};
    const objects = (Array.isArray(data.objects) ? data.objects : Array.isArray(data.bodies) ? data.bodies : []).filter(
        record,
    );
    const rows = objects
        .map((object) => {
            const stats = record(object.stats) ? object.stats : object;
            const bounds = Array.isArray(stats.bounds)
                ? stats.bounds.map((value) => Number(value).toFixed(3)).join(' / ')
                : Array.isArray(stats.bbox)
                  ? stats.bbox.map((value) => Number(value).toFixed(3)).join(' / ')
                  : '';
            const type =
                typeof object.primitive === 'string'
                    ? object.primitive
                    : typeof object.boolean === 'string'
                      ? `${object.boolean} (${object.base ?? ''} + ${object.tool ?? ''})`
                      : typeof object.source === 'string'
                        ? 'source'
                        : '';
            return `<tr><td>${escapeHtml(object.name)}</td><td>${escapeHtml(type)}</td><td>${escapeHtml(
                Number.isFinite(Number(stats.triangles)) ? Number(stats.triangles).toLocaleString() : '',
            )}</td><td>${escapeHtml(
                Number.isFinite(Number(stats.surface_area)) ? Number(stats.surface_area).toFixed(3) : '',
            )}</td><td>${escapeHtml(
                Number.isFinite(Number(stats.volume)) ? Number(stats.volume).toFixed(3) : '',
            )}</td><td>${escapeHtml(bounds)}</td></tr>`;
        })
        .join('');
    panel.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>body{font-family:var(--vscode-font-family);padding:16px;color:var(--vscode-foreground)}table{border-collapse:collapse;width:100%;margin:12px 0 24px}th,td{border:1px solid var(--vscode-panel-border);padding:4px 6px;text-align:left;vertical-align:top}th{font-weight:600}button{margin-right:8px}</style>
</head><body><h1>${t('3D model properties')}</h1><p>${escapeHtml(source)}</p>
<p><button id="save">${t('Save JSON…')}</button></p>
<p>${t('Bodies')}: ${objects.length}</p>
<h2>${t('Bodies')}</h2><table><thead><tr><th>${t('Body')}</th><th>${t('Type')}</th><th>${t(
        'Triangles',
    )}</th><th>${t('Surface area')}</th><th>${t('Volume')}</th><th>${t('Bounds')}</th></tr></thead><tbody>${
        rows || `<tr><td colspan="6">${t('No 3D bodies reported.')}</td></tr>`
    }</tbody></table>
<script nonce="${nonce}">const vscode=acquireVsCodeApi();document.getElementById('save').addEventListener('click',()=>vscode.postMessage({type:'save'}));</script>
</body></html>`;
    const subscription = panel.webview.onDidReceiveMessage(async (request: unknown) => {
        if (!record(request) || request.type !== 'save') return;
        const target = await vscode.window.showSaveDialog({
            defaultUri: path.isAbsolute(source)
                ? vscode.Uri.file(path.join(path.dirname(source), 'scene-report.json'))
                : undefined,
            filters: { JSON: ['json'] },
        });
        if (!target) return;
        try {
            await vscode.workspace.fs.writeFile(
                target,
                new TextEncoder().encode(`${JSON.stringify(report, null, 2)}\n`),
            );
        } catch (error) {
            showError(error, true);
        }
    });
    panel.onDidDispose(() => subscription.dispose());
}

function promptsFor(
    settings: Settings,
    candidate?: vscode.Uri,
    cwd?: string,
    releaseSelections: (() => void)[] = [],
    extensionUri?: vscode.Uri,
): CommandPrompts {
    async function inputFile(field: PathField) {
        const files = await vscode.window.showOpenDialog({
            title: field.label,
            defaultUri: vscode.Uri.file(settings.workingDirectory),
            canSelectFiles: field.kind !== 'directory',
            canSelectFolders: field.kind === 'directory',
            canSelectMany: false,
            filters: field.extensions ? { [t('Supported files')]: field.extensions } : undefined,
        });
        return files?.[0]?.fsPath;
    }

    function folderPath(title: string, suggested: string) {
        return vscode.window.showInputBox({
            title,
            prompt: t('Enter an output folder path'),
            value: suggested,
            ignoreFocusOut: true,
            validateInput: (value) => (value.trim() ? undefined : t('Enter a folder path.')),
        });
    }

    async function selectEntities(title: string, file: string | undefined, options: EntitySelectionOptions) {
        if (!file || previewFormat(file) !== 'drawing') return undefined;
        const result = await engineeringPreview.select(vscode.Uri.file(file), {
            ...options,
            mode: 'entities',
            title: t(title),
            count: options.count ?? 0,
            min: options.min ?? 1,
        });
        if (!result) return result;
        releaseSelections.push(result.release);
        return result.picks;
    }

    return {
        miniCad: {
            activeFile: candidate?.fsPath,
            async pick(title, choices) {
                return (
                    await vscode.window.showQuickPick(choices, {
                        title,
                        ignoreFocusOut: true,
                        matchOnDescription: true,
                    })
                )?.value;
            },
            async select(title, choices) {
                const picked = await vscode.window.showQuickPick(choices, {
                    title,
                    canPickMany: true,
                    ignoreFocusOut: true,
                    matchOnDescription: true,
                    placeHolder: t('Select one or more items and press Enter'),
                });
                return picked?.map(({ value }) => value);
            },
            text: async (title, validateInput, prompt) =>
                vscode.window.showInputBox({ title, validateInput, prompt, ignoreFocusOut: true }),
            file: (field) => inputFile({ ...field, label: t(field.label) }),
            inspect: (args) => miniCadInspect(args, settings, cwd),
            async selectPoints(title, count, file) {
                const target = file;
                if (!target || previewFormat(target) !== 'drawing') {
                    return process.env.CADCAM_TEST_NODE ? undefined : showPointPicker(title, count);
                }
                const result = await engineeringPreview.select(vscode.Uri.file(target), {
                    mode: 'points',
                    title: t(title),
                    count,
                    min: count || 2,
                });
                if (!result) return result;
                releaseSelections.push(result.release);
                return result.points;
            },
            async selectEdges(title, count, file) {
                const picked = await selectEntities(title, file, { count, min: count, edges: true, editable: true });
                if (picked === undefined) throw new Error(t('Geometry selection is not available for this preview.'));
                return picked;
            },
            selectEntities,
            inspectPanel: (source, report) => showDrawingInspector(source, report),
            scenePanel: (source, report) => showSceneInspector(source, report),
            drawingEditor:
                extensionUri && !process.env.CADCAM_TEST_NODE
                    ? () => openRecipeEditor(extensionUri, { mode: 'create', host: editorHost(settings, cwd) })
                    : undefined,
            editEditor:
                extensionUri && !process.env.CADCAM_TEST_NODE
                    ? (source: string) =>
                          openRecipeEditor(extensionUri, {
                              mode: 'edit',
                              source,
                              host: editorHost(settings, cwd),
                          })
                    : undefined,
            sceneEditor:
                extensionUri && !process.env.CADCAM_TEST_NODE
                    ? () => openRecipeEditor(extensionUri, { mode: 'scene', host: editorHost(settings, cwd) })
                    : undefined,
            profileEditor:
                extensionUri && !process.env.CADCAM_TEST_NODE
                    ? async (operation: 'extrude' | 'revolve', source: string, parameters: Record<string, string>) => {
                          const result = await openRecipeEditor(extensionUri, {
                              mode: operation,
                              source,
                              profile: { operation, source, parameters },
                              host: editorHost(settings, cwd),
                          });
                          if (result?.kind !== 'profiles') return undefined;
                          const profile = result.profile;
                          return {
                              handles: profile.handles.join(' '),
                              plane: profile.plane,
                              ...(operation === 'extrude'
                                  ? { thickness: String(profile.thickness ?? 10) }
                                  : { axis: profile.axis ?? 'X', angle: String(profile.angle ?? 360) }),
                          };
                      }
                    : undefined,
        },
        async input(field) {
            if (candidate && matches(candidate, field)) {
                const type = await vscode.workspace.fs.stat(candidate).then(
                    (info) => info.type,
                    () => 0,
                );
                if (type & (field.kind === 'directory' ? vscode.FileType.Directory : vscode.FileType.File)) {
                    const filename = candidate.fsPath;
                    candidate = undefined;
                    return filename;
                }
            }
            if (field.optional) {
                return vscode.window.showInputBox({
                    title: field.label,
                    prompt: t('Enter a path relative to the working directory or leave empty'),
                    ignoreFocusOut: true,
                });
            }
            return inputFile(field);
        },
        async parameter(field) {
            if (field.choices) {
                const picked = await vscode.window.showQuickPick(
                    field.choices.map((value) => ({
                        label: t(value),
                        description: value === field.default ? t('Default') : undefined,
                        value,
                    })),
                    { title: field.label, ignoreFocusOut: true },
                );
                return picked?.value;
            }
            return vscode.window.showInputBox({
                title: field.label,
                value: field.default,
                validateInput: (value) => (!field.optional && !value.trim() ? t('Enter a value.') : undefined),
                ignoreFocusOut: true,
            });
        },
        async output(field, suggested) {
            if (field.kind === 'directory') {
                const folder = await folderPath(field.label, suggested);
                return folder && path.resolve(path.dirname(suggested), folder);
            }
            const uri = await vscode.window.showSaveDialog({
                title: field.label,
                defaultUri: vscode.Uri.file(suggested),
                filters: field.extensions ? { [t('Supported files')]: field.extensions } : undefined,
            });
            return uri?.fsPath;
        },
        async outputDirectory(suggested) {
            return folderPath(t('Output folder'), suggested);
        },
        async args(app) {
            const supplied = await vscode.window.showInputBox({
                title: commandText(app === 'minicad' ? 'runMiniCadCommand' : 'runEgpCommand').title,
                prompt: t('Enter a JSON array of CLI arguments'),
                value: '["--help"]',
                ignoreFocusOut: true,
                validateInput: (value) => {
                    try {
                        if (strings(JSON.parse(value))) {
                            return undefined;
                        }
                    } catch {
                        // Use the same message for invalid JSON and invalid argument types.
                    }
                    return t('Enter a JSON array of strings.');
                },
            });
            return supplied === undefined ? undefined : JSON.parse(supplied);
        },
        async preset(presets) {
            return (
                await vscode.window.showQuickPick(
                    presets.map((preset) => ({
                        label: preset.name,
                        description: preset.id,
                        detail: preset.description,
                        preset,
                    })),
                    { title: t('CAD/CAM preset'), matchOnDescription: true, matchOnDetail: true },
                )
            )?.preset;
        },
        savePreset: (id) => savePendingScenario(settings.workspaceFolder, id),
        presetError(error) {
            showError(error, true);
        },
    };
}

function showError(error: unknown, interactive: boolean): RunResult {
    const result: RunResult = { status: 'error', steps: [], files: [], error: message(error) };
    output.appendLine(`[error] ${result.error}`);
    if (interactive) {
        void vscode.window.showErrorMessage(result.error!, t('Show Output')).then((action) => {
            if (action) {
                output.show(true);
            }
        });
    }
    return result;
}

async function run(
    title: string,
    settings: Settings,
    jobs: Job[],
    interactive: boolean,
    directory?: string,
    toolToken?: vscode.CancellationToken,
) {
    async function executeJobs(
        token?: vscode.CancellationToken,
        progress?: vscode.Progress<{ message?: string; increment?: number }>,
    ) {
        const controller = new AbortController();
        const subscription = token?.onCancellationRequested(() => controller.abort());
        if (token?.isCancellationRequested) {
            controller.abort();
        }
        let reported = 0;
        try {
            return await execute(
                jobs,
                settings,
                { signal: controller.signal, log: (text) => output.append(text) },
                (message, completed) => {
                    const percent = (100 * completed) / jobs.length;
                    progress?.report({ message, increment: percent - reported });
                    reported = percent;
                },
                directory,
            );
        } finally {
            subscription?.dispose();
        }
    }

    const result = interactive
        ? await vscode.window.withProgress(
              { title: `CAD/CAM: ${title}`, location: vscode.ProgressLocation.Notification, cancellable: true },
              (progress, token) => executeJobs(token, progress),
          )
        : await executeJobs(toolToken);
    for (const file of result.files) {
        openFiles.set(file, settings);
    }
    if (interactive && result.status === 'ok') {
        const files = result.files;
        const saved =
            files.length === 1
                ? t('Saved {0}.', path.basename(files[0]))
                : files.length > 1
                  ? t('Results are ready ({0}).', files.length)
                  : '';
        const simulation = result.steps.some((step) => step.simulation?.status === 'submitted')
            ? t('Simulation request submitted to EGP. Check playback in EGP.')
            : '';
        const summary = [saved, simulation].filter(Boolean).join(' ') || t('CAD/CAM finished.');
        const open = commandText('openResult').title;
        const show = t('Show Output');
        const actions = files.length ? [open, show] : [show];
        const notification = result.warnings?.length
            ? vscode.window.showWarningMessage([...result.warnings, summary].join(' '), ...actions)
            : vscode.window.showInformationMessage(summary, ...actions);
        void notification.then((action) => {
            if (action === open) {
                void pickResult(result.files).catch((error) => showError(error, true));
            }
            if (action === show) {
                output.show(true);
            }
        });
    } else if (interactive && result.status === 'error') {
        showError(result.error, true);
    }
    return result;
}

async function invocationSettings(request: Invocation, uri?: vscode.Uri, interactive = false) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const roots = folders.map((folder) => folder.uri.fsPath);
    if (!interactive && !roots.length) {
        throw new Error(t('Open a workspace folder before running CAD/CAM noninteractively.'));
    }
    if (!interactive && (!uri || !vscode.workspace.getWorkspaceFolder(uri))) {
        uri = folders[0]?.uri;
    }
    const folder = request.workspaceFolder && vscode.Uri.file(path.resolve(request.workspaceFolder));
    if (folder) {
        if (!interactive) {
            await assertWithinRoots(roots, [folder.fsPath]);
        }
        if (!((await vscode.workspace.fs.stat(folder)).type & vscode.FileType.Directory)) {
            throw new Error(t('Workspace path is not a directory: {0}', folder.fsPath));
        }
    }
    const settings = await settingsForCommand(folder || uri, Boolean(folder));
    if (!interactive) {
        // The extra root comes from VS Code configuration, never from the request.
        const configuredFolder = vscode.workspace.getWorkspaceFolder(folder || uri || folders[0].uri);
        const configuredOutput = settingsFor(configuredFolder?.uri ?? folders[0].uri, true, {}).outputDirectory;
        settings.allowedRoots = [...roots, ...(configuredOutput ? [configuredOutput] : [])];
    }
    return settings;
}

async function confirmRun(command: string, jobs: Job[], settings: Settings, token?: vscode.CancellationToken) {
    const planned = await Promise.all(jobs.map((job) => planJob(job, settings)));
    const files = [...new Set(planned.flatMap(({ outputs }) => outputs.map(({ path }) => path)))];
    if (token?.isCancellationRequested) {
        return false;
    }
    const id = command.replace(/^cadcam\./, '');
    const detail = [
        ...jobs.map((job) =>
            JSON.stringify(
                {
                    executable: job.launcher.path,
                    args: [...(job.launcher.args ?? []), ...job.args],
                    cwd: job.launcher.cwd ?? job.cwd,
                    inputs: job.inputs ?? [],
                },
                null,
                2,
            ),
        ),
        t('Output paths: {0}', files.length ? files.join('\n') : t('No explicit output paths')),
        ...(jobs.some((job) => job.overwrite) ? [t('Existing outputs may be overwritten.')] : []),
        ...(['runMiniCadCommand', 'runEgpCommand'].includes(id) ? [t('This request uses raw CLI arguments.')] : []),
    ].join('\n\n');
    const run = t('Run Command');
    const choice = await vscode.window.showWarningMessage(
        t('Run CAD/CAM command {0}?', command),
        { modal: true, detail },
        run,
    );
    return choice === run && !token?.isCancellationRequested;
}

export function deactivate() {
    stopRunningProcesses();
}

export function activate(context: vscode.ExtensionContext) {
    setTranslator((message, ...args) => vscode.l10n.t(message, ...args));
    output = vscode.window.createOutputChannel('CAD/CAM');
    engineeringPreview = new EngineeringPreview(context.extensionUri, requireTrust, output);
    context.subscriptions.push(output, engineeringPreview.register(), { dispose: () => openFiles.clear() });
    const commands = createCommands(context.asAbsolutePath('presets/builtin.json'), commandText);
    const recordRun = registerSidebar(context, {
        requireTrust,
        openResult: async (file, workspaceFolder) =>
            openResult(file, await settingsForCommand(vscode.Uri.file(workspaceFolder), true)),
        showError,
        repeat: (entry) => {
            const replay = repeatInvocation(entry);
            return replay
                ? invoke(replay.command, replay.request, undefined, false, replay)
                : Promise.resolve(cancelled());
        },
    });

    async function invoke(
        command: string,
        value: unknown,
        token?: vscode.CancellationToken,
        fromTool = false,
        repeating?: Pick<RunReplay, 'workingDirectory'>,
        temporarySource = false,
    ): Promise<RunResult> {
        const requestValue = value instanceof vscode.Uri ? undefined : value;
        const interactive =
            !fromTool && (requestValue === undefined || (record(requestValue) && requestValue.interactive === true));
        let title = t('Run Command');
        let workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
        let replay: RunReplay | undefined;
        let started = false;
        const releaseSelections: (() => void)[] = [];
        const controller = new AbortController();
        const cancellation = token?.onCancellationRequested(() => controller.abort());
        if (token?.isCancellationRequested) controller.abort();
        const saveHistory = async (result: RunResult) => {
            await recordRun(title, workspaceFolder, result, replay).catch((error) => {
                output.appendLine(t('Could not save CAD/CAM history: {0}', message(error)));
            });
        };
        try {
            requireTrust();
            if (typeof command !== 'string') {
                throw new Error(t('Unknown CAD/CAM command: {0}', String(command)));
            }
            title = commandText(command.replace(/^cadcam\./, '')).title;
            const request = requestValue === undefined ? {} : parseInvocation(requestValue);
            let uri = value instanceof vscode.Uri && value.scheme === 'file' ? value : activeUri();
            if (
                !uri &&
                !request.workspaceFolder &&
                interactive &&
                (vscode.workspace.workspaceFolders?.length ?? 0) > 1
            ) {
                uri = (
                    await vscode.window.showWorkspaceFolderPick({
                        placeHolder: t('Select the CAD/CAM workspace folder'),
                    })
                )?.uri;
                if (!uri) {
                    return cancelled();
                }
            }
            workspaceFolder =
                request.workspaceFolder ??
                (uri && vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath) ??
                workspaceFolder;
            const settings = await invocationSettings(request, uri, interactive);
            // Restore the default without overriding a scenario's own cwd template.
            settings.workingDirectory = repeating?.workingDirectory ?? settings.workingDirectory;
            workspaceFolder = settings.workspaceFolder;
            const selectingPreset = command === 'runPreset' || command === 'cadcam.runPreset';
            // Do not feed a MiniCAD project to an EGP command (or the reverse) from the active tab.
            const application = commandApplication(command.replace(/^cadcam\./, ''));
            const kind = uri ? await fileKind(uri) : undefined;
            const candidateFile = application && kind && kind !== application ? undefined : uri;
            const candidate =
                selectingPreset && candidateFile && path.relative(settings.presetsPath, candidateFile.fsPath) === ''
                    ? undefined
                    : candidateFile;
            const result = await commands.invoke(
                command,
                request,
                settings,
                async (name, jobs, directory, resolved, preset = false) => {
                    title = name;
                    if (resolved && !temporarySource) {
                        replay = { command, request: resolved, preset, workingDirectory: settings.workingDirectory };
                    }
                    if (fromTool || repeating) {
                        // Confirm and execute the same jobs. Re-read the scope only to
                        // enforce workspace or output root changes made while waiting.
                        if (!(await confirmRun(command, jobs, settings, token))) {
                            return cancelled();
                        }
                        requireTrust();
                        if (fromTool) {
                            const workspace = vscode.Uri.file(settings.workspaceFolder);
                            settings.allowedRoots = (await invocationSettings(request, workspace)).allowedRoots;
                        }
                    }
                    started = true;
                    return run(name, settings, jobs, interactive, directory, token);
                },
                interactive
                    ? promptsFor(settings, candidate, request.cwd, releaseSelections, context.extensionUri)
                    : undefined,
                Boolean(repeating),
                controller.signal,
            );
            if (started || result.status === 'error') {
                await saveHistory(result);
            }
            return result;
        } catch (error) {
            const result = showError(error, interactive);
            await saveHistory(result);
            return result;
        } finally {
            cancellation?.dispose();
            for (const release of releaseSelections) release();
        }
    }

    // Palette commands and agent tools share the command catalog and the same workflow runner.
    for (const id of commandIds) {
        context.subscriptions.push(
            vscode.commands.registerCommand('cadcam.' + id, (value, temporarySource) =>
                invoke(id, value, undefined, false, undefined, id === 'generateDimensions' && temporarySource === true),
            ),
        );
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.configureApplications', async (value) => {
            try {
                requireTrust();
                return await configureApplications(activeUri() ?? vscode.workspace.workspaceFolders?.[0]?.uri, value);
            } catch (error) {
                return showError(error, !record(value));
            }
        }),
        vscode.commands.registerCommand('cadcam.openResult', async (file?: string) => {
            try {
                requireTrust();
                if (typeof file === 'string') {
                    return await pickResult([file]);
                }
                if (openFiles.size) {
                    return await pickResult([...openFiles.keys()].reverse());
                }
                void vscode.window.showInformationMessage(t('Run a CAD/CAM command to produce results.'));
                return cancelled();
            } catch (error) {
                return showError(error, file === undefined);
            }
        }),
    );

    const toolResult = (value: unknown) =>
        new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value))]);
    context.subscriptions.push(
        vscode.lm.registerTool<Invocation>('cadcam_list_commands', {
            async invoke({ input }) {
                try {
                    requireTrust();
                    const request = parseInvocation(input);
                    const settings = await invocationSettings(request, activeUri());
                    return toolResult(await commands.list(settings, request));
                } catch (error) {
                    return toolResult(showError(error, false));
                }
            },
        }),
        vscode.lm.registerTool<{ command: string } & Invocation>('cadcam_run_command', {
            prepareInvocation: ({ input }) => ({ invocationMessage: t('Running CAD/CAM command {0}', input.command) }),
            async invoke({ input }, token) {
                return toolResult(forAgent(await invoke(input.command, input, token, true)));
            },
        }),
    );
}
