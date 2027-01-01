#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { createCommands, parseInvocation } from './commands/commands';
import { commandText } from './commands/commandText';
import { forAgent } from './workflow/agentResult';
import { assertWithinRoots } from './workflow/destinations';
import { message, record, RunResult } from './core/model';
import { getTemplate, listTemplates, loadLibrary } from './templates/library';
import { expand } from './templates/expand';
import { inspectPdf, convertPdfToDxf } from './preview/pdf/pdfInspection';
import { resolveSettings } from './config/settings';
import { findMiniCadInstallationAsync } from './minicad/minicadInstallation';
import { actions, executeAgent } from './technology/agentCli';
import { execute } from './workflow/workflow';

const launcherVariables: Record<string, string> = {
    'minicad.cliPath': 'CADCAM_MINICAD_LAUNCHER',
    'egp.cliPath': 'CADCAM_EGP_LAUNCHER',
};

async function requestText(file?: string) {
    if (file !== '-') {
        return file ? readFile(file, 'utf8') : '{}';
    }
    process.stdin.setEncoding('utf8');
    let text = '';
    for await (const chunk of process.stdin) {
        text += chunk;
    }
    return text;
}

async function auxiliary(action: string, value: unknown, restricted: boolean) {
    if (!record(value)) throw Error('Supply a JSON request object.');
    const extensionRoot = path.join(__dirname, '..');
    if (['list-templates', 'get-template', 'expand-template'].includes(action)) {
        const library = await loadLibrary(path.join(extensionRoot, 'templates'));
        if (action === 'list-templates') return listTemplates(library, value);
        const template = getTemplate(library, value.id);
        if (action === 'get-template')
            return Object.fromEntries(Object.entries(template).filter(([key]) => key !== 'recipe'));
        const locale = (
            typeof value.locale === 'string'
                ? value.locale
                : (process.env.CADCAM_LOCALE ?? Intl.DateTimeFormat().resolvedOptions().locale)
        ).toLowerCase();
        return {
            id: template.id,
            category: template.category,
            source: template.source,
            ...expand(template, value.values ?? {}, locale.startsWith('ru') ? 'ru' : 'en'),
        };
    }
    if (typeof value.file !== 'string' || path.extname(value.file).toLowerCase() !== '.pdf')
        throw Error('Supply a PDF file.');
    const file = path.resolve(value.file);
    const page = value.page ?? 1;
    if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) throw Error('Invalid PDF page.');
    if (restricted) await assertWithinRoots([process.cwd()], [file]);
    const signal = new AbortController().signal;
    if (action === 'inspect-pdf') return { file, result: await inspectPdf(extensionRoot, file, page, signal) };
    if (
        typeof value.output !== 'string' ||
        path.extname(value.output).toLowerCase() !== '.dxf' ||
        typeof value.scale !== 'number' ||
        !Number.isFinite(value.scale) ||
        value.scale <= 0
    )
        throw Error('Supply a DXF output and a positive scale.');
    const output = path.resolve(value.output);
    if (restricted) await assertWithinRoots([process.cwd()], [output]);
    return convertPdfToDxf(extensionRoot, file, output, page, value.scale, signal);
}

async function main() {
    const argv = process.argv.slice(2);
    const restricted = argv[0] === '--restrict-workspace';
    const [action, ...args] = restricted ? argv.slice(1) : argv;
    if (!action || action === '--help' || action === '-h') {
        process.stdout.write(
            'Usage: cadcam [--restrict-workspace] list [request.json|-] | cadcam [--restrict-workspace] run <command> [request.json|-] | list-templates|get-template|expand-template|inspect-pdf|convert-pdf [request.json|-]\nTechnology: ' +
                actions.join('|') +
                ' [request.json|-]\n',
        );
        return;
    }
    if (
        ['list-templates', 'get-template', 'expand-template', 'inspect-pdf', 'convert-pdf'].includes(action) &&
        args.length <= 1
    ) {
        process.stdout.write(
            JSON.stringify(
                await auxiliary(action, JSON.parse((await requestText(args[0])).replace(/^\uFEFF/, '')), restricted),
            ) + '\n',
        );
        return;
    }
    const technology = actions.includes(action) && args.length <= 1;
    if (
        !technology &&
        !(action === 'list' && args.length <= 1) &&
        !(action === 'run' && args.length >= 1 && args.length <= 2)
    ) {
        throw new Error('Use cadcam list or cadcam run <command>. Run cadcam --help for usage.');
    }
    const file = args[action === 'run' ? 1 : 0];
    const value: unknown = JSON.parse((await requestText(file)).replace(/^\uFEFF/, ''));
    if (!record(value)) throw Error('Supply a request object.');
    const request = parseInvocation(technology ? { workspaceFolder: value.workspaceFolder } : value);
    const workspace = path.resolve(request.workspaceFolder ?? '.');
    if (restricted) {
        await assertWithinRoots([process.cwd()], [workspace]);
    }
    if (!(await stat(workspace)).isDirectory()) {
        throw new Error(`Workspace path is not a directory: ${workspace}`);
    }
    const settings = resolveSettings(
        workspace,
        (key) => {
            if (key === 'presetsPath') {
                return process.env.CADCAM_PRESETS_PATH;
            }
            const variable = launcherVariables[key];
            const value = variable && process.env[variable];
            if (!value) return undefined;
            return /^[{"]/.test(value.trim()) ? JSON.parse(value) : value;
        },
        await findMiniCadInstallationAsync(),
    );
    if (restricted) {
        settings.allowedRoots = [process.cwd()];
    }
    const commands = createCommands(path.join(__dirname, '../presets/builtin.json'), commandText);
    if (action === 'list') {
        process.stdout.write(JSON.stringify(await commands.list(settings, request)) + '\n');
        return;
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on('SIGINT', cancel).on('SIGTERM', cancel);
    try {
        if (technology) {
            const response = await executeAgent(action, value, settings, controller.signal, (command, request) =>
                commands.invoke(
                    command,
                    parseInvocation(request),
                    settings,
                    (_name, jobs, directory) =>
                        execute(
                            jobs,
                            settings,
                            { signal: controller.signal, log: (text) => process.stderr.write(text) },
                            undefined,
                            directory,
                        ),
                    undefined,
                    false,
                    controller.signal,
                ),
            );
            process.stdout.write(JSON.stringify(response) + '\n');
            if (record(response) && 'status' in response && response.status === 'error') process.exitCode = 1;
            return;
        }
        const result = await commands.invoke(
            args[0],
            request,
            settings,
            (_name, jobs, directory) =>
                execute(
                    jobs,
                    settings,
                    { signal: controller.signal, log: (text) => process.stderr.write(text) },
                    undefined,
                    directory,
                ),
            undefined,
            false,
            controller.signal,
        );
        printResult(result);
    } finally {
        process.off('SIGINT', cancel).off('SIGTERM', cancel);
    }
}

function printResult(result: RunResult) {
    process.stdout.write(JSON.stringify(forAgent(result)) + '\n');
    process.exitCode = result.status === 'ok' ? 0 : result.status === 'cancelled' ? 130 : 1;
}

void main().catch((error) => printResult({ status: 'error', steps: [], files: [], error: message(error) }));
