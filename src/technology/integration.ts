import { registerCuttingPanel } from './cuttingPanel';
import { CuttingDataStore } from './cuttingDatabase';
import * as vscode from 'vscode';
import * as path from 'node:path';
import { useTool, validateCam } from './agentService';
import { message, record, Settings } from '../core/model';
import { t } from '../core/localization';
import { bundledCatalog, checkCatalog } from './catalogFile';

import { isToolKind } from './rules';
import { LibraryTool, ToolLibrary, fingerprint, toolDefinition } from './library';
import { queries, queryTechnology } from './agentSelection';
import { openToolLibrary } from './libraryPanel';
import { toolLibraryDatabase } from './toolLibraryDatabase';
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

function findTool(tools: LibraryTool[], value: unknown) {
    if (!record(value) || !isToolKind(value.kind) || typeof value.key !== 'string')
        throw Error('Choose a tool library record.');
    const found = tools.find((entry) => entry.kind === value.kind && entry.key === value.key);
    if (!found) throw Error('Tool is no longer in the library. Refresh and retry.');
    return found;
}

export function technologyDatabase(context: vscode.ExtensionContext) {
    const configured = vscode.workspace.getConfiguration('cadcam').get<string>('technology.database', '').trim();
    if (configured && (!path.isAbsolute(configured) || path.relative(bundledCatalog, configured) === ''))
        throw Error('Choose an absolute path to a separate SQLite catalog.');
    return { file: configured || path.join(context.globalStorageUri.fsPath, 'catalog.sqlite3'), managed: !configured };
}
export function registerTechnology(context: vscode.ExtensionContext, host: Host) {
    function storeFor() {
        const { file, managed } = technologyDatabase(context);
        return new CuttingDataStore(file, managed);
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.chooseCatalog', async () => {
            host.requireTrust();
            const choices = [
                { label: t('Open SQLite catalog'), id: 'open' },
                { label: t('Save a copy of the catalog'), id: 'copy' },
                { label: t('Use VS Code profile catalog'), id: 'default' },
            ];
            const chosen = await vscode.window.showQuickPick(choices, {
                title: t('Materials and cutting data'),
            });
            if (!chosen) return;
            const filters = { SQLite: ['sqlite3', 'sqlite', 'db'] };
            const config = vscode.workspace.getConfiguration('cadcam');
            if (chosen.id === 'copy') {
                const store = storeFor();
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
            return storeFor();
        },
        () => host.requireTrust(),
    );
    function library(settings: Settings, signal: AbortSignal, database = toolLibraryDatabase()) {
        // The only non-workspace resource is the fixed per-user library (or the user setting).
        // Callers may not supply arbitrary CLI flags, and agent project paths are checked separately.
        return new ToolLibrary((args) => host.call(args, { ...settings, allowedRoots: undefined }, signal), database);
    }
    async function readOnly(input: unknown, token: vscode.CancellationToken, mode: string) {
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
            const settings = await host.settings(request);
            return result(
                await queryTechnology(mode, input, storeFor(), async () => {
                    const snapshot = await library(settings, controller.signal).list();
                    controller.signal.throwIfAborted();
                    return snapshot;
                }),
            );
        } catch (error) {
            return result({ status: 'error', error: message(error) });
        } finally {
            sub.dispose();
        }
    }
    let current: vscode.WebviewPanel | undefined;
    context.subscriptions.push(
        ...queries.map((mode) =>
            vscode.lm.registerTool<unknown>('cadcam_' + mode, {
                invoke: ({ input }, token) => readOnly(input, token, mode),
            }),
        ),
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
                    const { value, target } = await useTool(
                        input,
                        settings,
                        library(settings, controller.signal),
                        controller.signal,
                    );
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
    return async (input: Record<string, unknown>, settings: Settings, token: vscode.CancellationToken) => {
        const controller = new AbortController();
        const sub = token.onCancellationRequested(() => controller.abort());
        try {
            host.requireTrust();
            if (token.isCancellationRequested) controller.abort();
            controller.signal.throwIfAborted();
            return await validateCam(
                input,
                settings,
                storeFor(),
                () => library(settings, controller.signal).list(),
                (args) => host.call(args, settings, controller.signal),
            );
        } finally {
            sub.dispose();
        }
    };
}
