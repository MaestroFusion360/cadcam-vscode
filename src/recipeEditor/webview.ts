import { drawingFontDirectories, drawingFontUrls } from '../drawingFonts';
import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { t } from '../localization';
import { message, record } from '../model';

type EditorLayout =
    | { editor: 'scene'; mode: 'scene' | 'inspect'; fontResource?: vscode.Uri }
    | { editor: 'drawing'; mode: 'create' | 'edit' | 'inspect'; fontResource?: vscode.Uri };

type Slots = Record<string, string>;

const activeRecipeWebviews = new Set<vscode.WebviewPanel>();

/** Active recipe editor panels, used by extension-host integration tests. */
export function recipeWebviewPanels(): readonly vscode.WebviewPanel[] {
    return [...activeRecipeWebviews];
}

function escapeText(text: string) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
}

function render(template: string, slots: Slots) {
    return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
        if (!Object.hasOwn(slots, name)) throw new Error(`Missing recipe editor layout slot: ${name}`);
        return slots[name];
    });
}

function readSlots(layout: string): Slots {
    const slots: Slots = {};
    for (const match of layout.matchAll(/<!-- slot:(\w+) -->\s*([\s\S]*?)(?=<!-- slot:|$)/g)) {
        const [, name, content] = match;
        if (Object.hasOwn(slots, name)) throw new Error(`Duplicate recipe editor layout slot: ${name}`);
        slots[name] = content.trim();
    }
    return slots;
}

export async function createRecipeWebview<Message extends { type: string } = { type: string; [key: string]: unknown }>(
    extension: vscode.Uri,
    title: string,
    options: EditorLayout & { resources?: vscode.Uri[] },
) {
    const fonts = options.editor === 'drawing' ? drawingFontDirectories(extension, options.fontResource) : [];
    const root = vscode.Uri.joinPath(extension, 'resources', 'recipe-editor');
    const bundle = vscode.Uri.joinPath(extension, 'out', 'recipe-editor');
    const [template, layout] = await Promise.all([
        readFile(vscode.Uri.joinPath(root, 'index.html').fsPath, 'utf8'),
        readFile(vscode.Uri.joinPath(root, 'partials', `${options.editor}.html`).fsPath, 'utf8'),
    ]);
    const slots = readSlots(layout);
    const inspect = options.mode === 'inspect';
    if (options.editor === 'drawing') {
        slots.actions = render(slots.actions, { headerGrid: inspect ? slots.grid : '' });
        slots.right = render(slots.right, {
            panelGrid: inspect ? '' : slots.grid,
            settingsHidden: inspect ? ' hidden' : '',
            panelCoordinate: inspect ? '' : slots.coordinate,
            panelFeedback: inspect ? '' : slots.feedback,
        });
        slots.status = render(slots.status, { commandBar: inspect ? render(slots.commandBar, slots) : '' });
    } else {
        const inspection = {
            loading: escapeText(t('Loading…')),
            inspectionTabs: inspect ? slots.inspectionTabs : '',
            parameterAttributes: inspect
                ? 'role="tabpanel" aria-labelledby="tab-button-params"'
                : 'aria-labelledby="scene-parameters-title"',
            parameterHeading: inspect ? '' : slots.parameterHeading,
            jsonPanel: inspect ? slots.jsonPanel : '',
            orbitHint: inspect ? slots.orbitHint : '',
            zoomControls: inspect ? slots.zoomControls : '',
        };
        slots.stage = render(slots.stage, inspection);
        slots.right = render(slots.right, inspection);
    }
    const panel = vscode.window.createWebviewPanel('cadcam.recipeEditor', title, vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [root, bundle, ...fonts, ...(options.resources ?? [])],
    });
    const version = Date.now().toString(36);
    const resource = (uri: vscode.Uri) => `${panel.webview.asWebviewUri(uri)}?v=${version}`;
    const iconRoot = String(panel.webview.asWebviewUri(vscode.Uri.joinPath(root, 'icons')));
    const source = panel.webview.cspSource;
    const self = options.editor === 'drawing' ? " 'self'" : '';
    const wasm = options.editor === 'drawing' ? " 'wasm-unsafe-eval'" : '';
    const object = options.editor === 'scene' ? " object-src 'none';" : '';
    const csp = [
        `default-src 'none'; base-uri 'none'; form-action 'none';${object}`,
        `style-src ${source}${self} 'unsafe-inline'; script-src ${source}${self}${wasm};`,
        `connect-src ${source}${self} blob:; img-src ${source} blob: data:;`,
        `font-src ${source} blob: data:; worker-src ${source} blob:;`,
    ].join(' ');
    const stylesheets = [
        'base/tokens.css',
        'base/reset.css',
        'ui/fields.css',
        'ui/lists.css',
        'ui/toolbars.css',
        'ui/dialogs.css',
        'ui/menus.css',
        'ui/status.css',
        'ui/panels.css',
        `editors/${options.editor}.css`,
        'ui/layout.css',
        'ui/buttons.css',
    ];
    const html = render(template, {
        ...slots,
        tools: slots.tools.replaceAll('{{iconRoot}}', iconRoot),
        stage: slots.stage.replaceAll('{{iconRoot}}', iconRoot),
        iconRoot,
        title: escapeText(title),
        editor: options.editor,
        drawingFonts: options.editor === 'drawing' ? await drawingFontUrls(panel.webview, fonts) : '',
        csp,
        styles: stylesheets
            .map(
                (file) =>
                    `<link rel="stylesheet" href="${resource(vscode.Uri.joinPath(root, 'css', ...file.split('/')))}">`,
            )
            .join('\n    '),
        script: resource(vscode.Uri.joinPath(bundle, 'app.js')),
    });
    let disposed = false;
    let deliveryReported = false;
    activeRecipeWebviews.add(panel);
    panel.onDidDispose(() => {
        disposed = true;
        activeRecipeWebviews.delete(panel);
    });
    const post = (value: Message) => {
        if (disposed) return Promise.resolve(false);
        return Promise.resolve()
            .then(() => panel.webview.postMessage(value))
            .then((delivered) => {
                if (!delivered && !disposed) throw new Error('Webview rejected the message.');
                return delivered;
            })
            .catch((error: unknown) => {
                if (!disposed) {
                    const type = record(value) ? String(value.type) : 'unknown';
                    console.error(`CAD/CAM: could not deliver ${type}: ${message(error)}`);
                    if (!deliveryReported) {
                        deliveryReported = true;
                        void vscode.window.showErrorMessage(
                            t('Could not deliver editor message {0}. Reload the editor. {1}', type, message(error)),
                        );
                    }
                }
                return false;
            });
    };
    return { panel, html, resource, post };
}
