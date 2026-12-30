import { registerCuttingPanel } from './cuttingPanel';
import { CuttingDataStore } from './cuttingDatabase';
import * as vscode from 'vscode';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { stat } from 'node:fs/promises';
import { message, record, Settings } from '../core/model';
import { t } from '../core/localization';
import { activeUri } from '../ui/activeFile';
import { bundledCatalog, checkCatalog } from './catalogFile';
import { assertWithinRoots } from '../workflow/destinations';
import { describeRules, isToolKind } from './rules';
import { LibraryTool, ToolLibrary, fingerprint, positive, toolDefinition } from './library';
import { selectTools, parseSelection } from './selectTool';
import { openToolLibrary } from './libraryPanel';
import type { Invocation } from '../commands/commandContracts';

type Host = {
    requireTrust(): void;
    settings(request: Invocation, interactive?: boolean): Promise<Settings>;
    call(args: string[], settings: Settings, signal: AbortSignal): Promise<unknown>;
    activeSource(): string | undefined;
    openResult(file: string, settings: Settings): Promise<void>;
};

function result(value: unknown) {
    return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value))]);
}

function configuredDatabase() {
    const value = vscode.workspace.getConfiguration('cadcam').get<string>('toolLibrary.database', '').trim();
    if (!value) return undefined;
    const filename = value.startsWith('~/') || value.startsWith('~\\') ? path.join(homedir(), value.slice(2)) : value;
    if (!path.isAbsolute(filename)) throw Error('Tool library database setting must be an absolute path.');
    return filename;
}

function sourcePath(value: unknown, settings: Settings) {
    if (typeof value !== 'string' || !/\.(dxf|cnc)$/i.test(value)) throw Error('Choose a DXF or CNC project.');
    return path.resolve(settings.workspaceFolder, value);
}
async function newProjectOutput(source: string, output: unknown, settings: Settings) {
    const target = sourcePath(output, settings);
    const sidecar = (filename: string) =>
        /\.dxf$/i.test(filename) ? [filename, filename.slice(0, -4) + '.cam.json'] : [filename];
    const inputs = sidecar(source),
        outputs = sidecar(target);
    if (inputs.some((file) => outputs.some((other) => path.relative(file, other) === '')))
        throw Error('Choose a separate output project.');
    if (settings.allowedRoots) await assertWithinRoots(settings.allowedRoots, [...inputs, ...outputs]);
    if (
        await stat(source).then(
            (value) => !value.isFile(),
            () => true,
        )
    )
        throw Error('Source project is unavailable.');
    for (const filename of outputs) {
        if (
            await stat(filename).then(
                () => true,
                (error: NodeJS.ErrnoException) => {
                    if (error.code === 'ENOENT') return false;
                    throw error;
                },
            )
        )
            throw Error('Output already exists. Choose a new project path.');
    }
    return target;
}
function findTool(tools: LibraryTool[], value: unknown) {
    if (!record(value) || !isToolKind(value.kind) || typeof value.key !== 'string')
        throw Error('Choose a tool library record.');
    const found = tools.find((entry) => entry.kind === value.kind && entry.key === value.key);
    if (!found) throw Error('Tool is no longer in the library. Refresh and retry.');
    return found;
}

export function registerTechnology(context: vscode.ExtensionContext, host: Host) {
    const storage = context.globalStorageUri.fsPath;
    function storeFor(workspace?: string) {
        const configured = vscode.workspace.getConfiguration('cadcam').get<string>('technology.database', '').trim();
        if (configured) {
            if (!path.isAbsolute(configured) || path.relative(bundledCatalog, configured) === '')
                throw Error('Choose an absolute path to a separate SQLite catalog.');
            return new CuttingDataStore(configured, [], false);
        }
        const legacy = [path.join(storage, 'scenarios.sqlite3')];
        if (workspace) legacy.unshift(path.join(workspace, '.cadcam', 'scenarios.sqlite3'));
        return new CuttingDataStore(path.join(storage, 'catalog.sqlite3'), legacy);
    }
    function knowledge(workspace?: string) {
        const store = storeFor(workspace);
        return { catalog: store.catalog(), store };
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.chooseCatalog', async () => {
            host.requireTrust();
            const ru = vscode.env.language.startsWith('ru');
            const choices = [
                { label: ru ? 'Открыть базу SQLite' : 'Open SQLite catalog', id: 'open' },
                { label: ru ? 'Сохранить копию базы' : 'Save a copy of the catalog', id: 'copy' },
                { label: ru ? 'Использовать базу профиля VS Code' : 'Use VS Code profile catalog', id: 'default' },
            ];
            const chosen = await vscode.window.showQuickPick(choices, {
                title: ru ? 'База материалов и режимов' : 'Materials and cutting data',
            });
            if (!chosen) return;
            const filters = { SQLite: ['sqlite3', 'sqlite', 'db'] };
            const config = vscode.workspace.getConfiguration('cadcam');
            if (chosen.id === 'copy') {
                const store = storeFor(defaultWorkspace());
                store.catalog();
                const file = await vscode.window.showSaveDialog({ filters });
                if (!file || file.scheme !== 'file') return;
                store.exportCopy(file.fsPath);
                return;
            }
            let target: string | undefined;
            if (chosen.id === 'open') {
                const file = (await vscode.window.showOpenDialog({ filters, canSelectMany: false }))?.[0];
                if (!file || file.scheme !== 'file') return;
                if (path.relative(bundledCatalog, file.fsPath) === '')
                    throw Error('Choose a user copy of the catalog.');
                checkCatalog(file.fsPath);
                target = file.fsPath;
            }
            await config.update('technology.database', target, vscode.ConfigurationTarget.Global);
            await vscode.commands.executeCommand('cadcam.cuttingData');
        }),
    );
    registerCuttingPanel(
        context,
        () => {
            host.requireTrust();
            return storeFor(defaultWorkspace());
        },
        () => host.requireTrust(),
    );
    function defaultWorkspace() {
        const uri = activeUri();
        return ((uri && vscode.workspace.getWorkspaceFolder(uri)) ?? vscode.workspace.workspaceFolders?.[0])?.uri
            .fsPath;
    }
    function library(settings: Settings, signal: AbortSignal, database = configuredDatabase()) {
        // The only non-workspace resource is the fixed per-user library (or the user setting).
        // Callers may not supply arbitrary CLI flags, and agent project paths are checked separately.
        return new ToolLibrary((args) => host.call(args, { ...settings, allowedRoots: undefined }, signal), database);
    }
    async function readOnly(input: unknown, token: vscode.CancellationToken, mode: 'rules' | 'select') {
        const controller = new AbortController();
        const sub = token.onCancellationRequested(() => controller.abort());
        if (token.isCancellationRequested) controller.abort();
        try {
            host.requireTrust();
            controller.signal.throwIfAborted();
            const request =
                record(input) && typeof input.workspaceFolder === 'string'
                    ? { workspaceFolder: input.workspaceFolder }
                    : {};
            if (mode === 'rules') {
                const workspace = request.workspaceFolder
                    ? (await host.settings(request)).workspaceFolder
                    : defaultWorkspace();
                const { catalog } = knowledge(workspace);
                return result(describeRules(catalog, input));
            }
            parseSelection(input);
            const settings = await host.settings(request);
            const { catalog, store } = knowledge(settings.workspaceFolder);
            const snapshot = await library(settings, controller.signal).list();
            return result(await selectTools(catalog, snapshot, store, input));
        } catch (error) {
            return result({ status: 'error', error: message(error) });
        } finally {
            sub.dispose();
        }
    }
    let current: vscode.WebviewPanel | undefined;
    context.subscriptions.push(
        vscode.lm.registerTool<unknown>('cadcam_machining_rules', {
            invoke: ({ input }, token) => readOnly(input, token, 'rules'),
        }),
        vscode.lm.registerTool<unknown>('cadcam_select_tool', {
            invoke: ({ input }, token) => readOnly(input, token, 'select'),
        }),
        vscode.lm.registerTool<unknown>('cadcam_use_library_tool', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Use Library Tool'),
                confirmationMessages: {
                    title: t('Use Library Tool'),
                    message: t(
                        'Copy the selected library tool to a new project? {0}',
                        record(input) ? String(input.output ?? '') : '',
                    ),
                },
            }),
            async invoke({ input }, token) {
                const controller = new AbortController();
                const sub = token.onCancellationRequested(() => controller.abort());
                if (token.isCancellationRequested) controller.abort();
                try {
                    host.requireTrust();
                    controller.signal.throwIfAborted();
                    if (!record(input)) throw Error('Supply a library tool request.');
                    const settings = await host.settings(
                        typeof input.workspaceFolder === 'string' ? { workspaceFolder: input.workspaceFolder } : {},
                    );
                    const source = sourcePath(input.source, settings);
                    const target = await newProjectOutput(source, input.output, settings);
                    const lib = library(settings, controller.signal);
                    const snapshot = await lib.list();
                    const entry = findTool(snapshot.tools, input);
                    const number = input.number;
                    if (
                        number !== undefined &&
                        (!positive(number) ||
                            !Number.isInteger(number) ||
                            number > (entry.kind === 'milling' ? 9999 : 99))
                    )
                        throw Error('Invalid project tool number.');
                    if (input.fingerprint !== undefined && input.fingerprint !== fingerprint(entry))
                        throw Error('The library geometry changed. Select the tool again.');
                    controller.signal.throwIfAborted();
                    const value = await lib.use(entry, source, target, number as number | undefined);
                    if (input.openPreview !== false) {
                        try {
                            await host.openResult(target, settings);
                        } catch (error) {
                            return result({ ...value, previewWarning: message(error) });
                        }
                    }
                    return result(value);
                } catch (error) {
                    return result({ status: 'error', error: message(error) });
                } finally {
                    sub.dispose();
                }
            },
        }),
        vscode.commands.registerCommand('cadcam.toolLibrary', async () => {
            try {
                host.requireTrust();
                if (current) {
                    current.reveal();
                    return;
                }
                const settings = await host.settings({}, true);
                const controller = new AbortController();
                const lib = library(settings, controller.signal);
                let initialDatabase: string | undefined;
                const read = async () => {
                    host.requireTrust();
                    const snapshot = await lib.list();
                    if (initialDatabase !== undefined && initialDatabase !== snapshot.database)
                        throw Error('Library database changed. Reopen the library.');
                    initialDatabase = snapshot.database;
                    return snapshot;
                };
                async function state() {
                    const snapshot = await read();
                    return {
                        ...snapshot,
                        tools: snapshot.tools.map((entry) => ({
                            ...entry,
                            fingerprint: fingerprint(entry),
                        })),
                    };
                }
                async function edit(request: Record<string, unknown>) {
                    host.requireTrust();
                    if (request.action === 'refresh') return state();
                    const snapshot = await read();
                    const action = request.action;
                    let focus: { kind: string; key: unknown } | undefined;
                    if (action === 'import' || action === 'export') {
                        const options = { filters: { JSON: ['json'] } };
                        const file =
                            action === 'import'
                                ? (await vscode.window.showOpenDialog({ ...options, canSelectMany: false }))?.[0]
                                : await vscode.window.showSaveDialog(options);
                        if (file && file.scheme === 'file') await lib.run(action, { file: file.fsPath });
                    } else if (action === 'new') {
                        if (!isToolKind(request.kind)) throw Error('Invalid tool kind.');
                        const saved = await lib.save(request.kind, toolDefinition(request.kind, request.tool));
                        focus = { kind: request.kind, key: saved.key };
                    } else {
                        const entry = findTool(snapshot.tools, request);
                        if (request.fingerprint !== fingerprint(entry))
                            throw Error('Tool geometry changed. Refresh before editing.');
                        if (action === 'save') await lib.save(entry.kind, request.tool, entry.key);
                        else if (action === 'copy') {
                            const copied = await lib.copy(entry);
                            focus = { kind: entry.kind, key: copied.key };
                        } else if (action === 'delete') {
                            const confirm = t('Delete');
                            if (
                                (await vscode.window.showWarningMessage(
                                    t('Delete tool {0} from the library?', String(entry.tool.name)),
                                    { modal: true },
                                    confirm,
                                )) === confirm
                            ) {
                                await lib.delete(entry);
                            }
                        } else throw Error('Unknown library action.');
                    }
                    return { ...(await state()), focus };
                }
                current = await openToolLibrary(context, state, edit, () => {
                    controller.abort();
                    current = undefined;
                });
            } catch (error) {
                void vscode.window.showErrorMessage(message(error));
            }
        }),
    );
}
