import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { Destination, cliDestinations, requireNew, reserve } from './destinations';
import {
    App,
    Launcher,
    Parameter,
    PathField,
    Preset,
    RunOptions,
    RunResult,
    Settings,
    StepResult,
    message,
    record,
    strings,
} from './model';
import { expand } from './presets';
import { RunContext, checkCancelled, runProcess } from './processRunner';
import { writeSimulationBundle } from './simulation';

export interface Prompts {
    input(field: PathField): Promise<string | undefined>;
    parameter(field: Parameter): Promise<string | undefined>;
    output(field: PathField, suggested: string): Promise<string | undefined>;
}

interface Job {
    app: App;
    args: string[];
    cwd: string;
    launcher: Launcher;
    inputs?: string[];
    report?: string;
    bundle?: { source: string; program: string; manifest: string };
    allowGui?: boolean;
}

function runDirectory(settings: Settings, id: string) {
    return path.join(settings.outputDirectory, `${id}-${randomUUID().slice(0, 12)}`);
}

export async function preparePreset(preset: Preset, settings: Settings, options: RunOptions, prompts?: Prompts) {
    const directory = runDirectory(settings, preset.id);
    const workspace = settings.workspaceFolder;
    const variables: Record<string, string> = Object.assign(Object.create(null), {
        workspaceFolder: workspace,
        outputDirectory: settings.outputDirectory,
        runDirectory: directory,
    });
    const inputValues = options.inputs ?? {};
    const outputValues = options.outputs ?? {};
    const parameterValues = options.parameters ?? {};
    for (const [values, fields] of [
        [inputValues, preset.inputs],
        [outputValues, preset.outputs],
        [parameterValues, preset.parameters],
    ] as const) {
        for (const [key, value] of Object.entries(values)) {
            if (!Object.hasOwn(fields ?? {}, key) || typeof value !== 'string') {
                throw new Error(`Unknown or invalid field ${key} for ${preset.name}.`);
            }
        }
    }
    for (const [key, field] of Object.entries(preset.parameters ?? {})) {
        const value = Object.hasOwn(parameterValues, key)
            ? parameterValues[key]
            : prompts
              ? await prompts.parameter(field)
              : (field.default ?? (field.optional ? '' : undefined));
        if (value === undefined && prompts) {
            return;
        }
        if (
            value === undefined ||
            (!value && !field.optional) ||
            (value && field.choices && !field.choices.includes(value))
        ) {
            throw new Error(`Supply a valid value for ${field.label}.`);
        }
        variables[key] = value;
    }
    for (const [key, field] of Object.entries(preset.inputs ?? {})) {
        const value = Object.hasOwn(inputValues, key)
            ? inputValues[key]
            : field.path !== undefined
              ? expand(field.path, variables)
              : prompts
                ? await prompts.input(field)
                : field.optional
                  ? ''
                  : undefined;
        if (value === undefined && prompts) {
            return;
        }
        if (!value && !field.optional) {
            throw new Error(`Supply the input ${key} (${field.label}).`);
        }
        variables[key] = value ? path.resolve(workspace, value) : '';
    }
    for (const [key, field] of Object.entries(preset.outputs ?? {})) {
        const suggested = path.resolve(directory, expand(field.path ?? key, variables));
        const value = Object.hasOwn(outputValues, key)
            ? outputValues[key]
            : prompts && preset.steps.length === 1
              ? await prompts.output(field, suggested)
              : suggested;
        if (value === undefined) {
            return;
        }
        if (!value && !field.optional) {
            throw new Error(`Supply the output ${key} (${field.label}).`);
        }
        variables[key] = value ? path.resolve(workspace, value) : '';
    }
    const cwd = options.cwd
        ? path.resolve(workspace, options.cwd)
        : preset.cwd
          ? path.resolve(workspace, expand(preset.cwd, variables))
          : settings.workingDirectory;
    const expandPaths = (value: string) => path.resolve(cwd, expand(value, variables));
    const jobs = preset.steps.map((step): Job => {
        const stepCwd = step.cwd ? expandPaths(step.cwd) : cwd;
        const args = [
            ...step.command,
            ...(step.args ?? []).flatMap((arg) => {
                if (typeof arg === 'string') {
                    return [expand(arg, variables)];
                }
                if (!Object.hasOwn(variables, arg.when)) {
                    throw new Error(`Unknown preset variable ${arg.when}.`);
                }
                const value = variables[arg.when];
                return (arg.equals === undefined ? !!value : value === arg.equals)
                    ? arg.values.map((value) => expand(value, variables))
                    : [];
            }),
        ];
        const launcher = settings.launchers[step.app];
        const actualCwd = launcher.cwd ?? stepCwd;
        const stepPath = (value: string) => path.resolve(actualCwd, expand(value, variables));
        const bundle = step.bundle && {
            source: stepPath(step.bundle.source),
            program: stepPath(step.bundle.program),
            manifest: stepPath(step.bundle.manifest),
        };
        return {
            app: step.app,
            args,
            cwd: stepCwd,
            launcher,
            bundle,
            allowGui: true,
            report: step.report && stepPath(step.report),
            inputs: step.inputs
                ?.map((value) => expand(value, variables))
                .filter(Boolean)
                .map((value) => path.resolve(actualCwd, value)),
        };
    });
    return { jobs, directory };
}

function useGui(job: Job, settings: Settings) {
    const gui = settings.gui.egp;
    if (!job.allowGui || job.app !== 'egp' || job.args[0] !== 'simulate' || !gui) {
        return job;
    }
    // The desktop entry point requires an explicit language. Let the CLI detect it for Auto.
    const [, source, ...options] = job.args;
    if (!source || source.startsWith('-') || ![2, 4].includes(options.length)) {
        return job;
    }
    const parameters = new Map<string, string>();
    for (let index = 0; index < options.length; index += 2) {
        const [flag, value] = options.slice(index, index + 2);
        if (!['--lang', '--bundle'].includes(flag) || !value || value.startsWith('-') || parameters.has(flag)) {
            return job;
        }
        parameters.set(flag, value);
    }
    const language = parameters.get('--lang');
    if (language !== 'fanuc_mill' && language !== 'fanuc_turn') {
        return job;
    }
    const cwd = job.launcher.cwd ?? job.cwd;
    const bundle = parameters.get('--bundle');
    return {
        ...job,
        launcher: gui,
        args: [
            '--simulate',
            path.resolve(cwd, source),
            '--lang',
            language,
            ...(bundle ? ['--bundle', path.resolve(cwd, bundle)] : []),
        ],
    };
}

async function collect(destination: Destination): Promise<string[]> {
    const info = await stat(destination.path).catch(() => undefined);
    if (info?.isFile()) {
        return [destination.path];
    }
    if (!info?.isDirectory()) {
        return [];
    }
    const entries = await readdir(destination.path, {
        withFileTypes: true,
        recursive: true,
    });
    return [
        destination.path,
        ...entries
            .filter((entry) => entry.isFile())
            .map((entry) => path.join(entry.parentPath, entry.name))
            .sort(),
    ];
}

function failure(step: StepResult) {
    const details =
        record(step.report) && typeof step.report.error === 'string'
            ? step.report.error
            : (step.stderr.trim() || step.stdout.trim()).split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
    return `${step.app} ${step.args[0]} failed (${step.signal ?? `exit ${step.exitCode}`}).${details ? ' ' + details.slice(0, 300) : ''}`;
}

function simulationRequest(job: Job) {
    const separator = job.args.indexOf('--');
    const options = job.args.slice(1, separator < 0 ? undefined : separator);
    return (
        job.app === 'egp' &&
        job.args[0] === 'simulate' &&
        !options.some((arg) => arg === '-h' || (arg.startsWith('--') && '--help'.startsWith(arg)))
    );
}

function postprocessOptions(args: string[]) {
    const separator = args.indexOf('--');
    const end = separator < 0 ? args.length : separator;
    const options = args.slice(2, end);
    const values = (name: string) =>
        options.flatMap((arg, index) => {
            const [flag, inline] = arg.split('=', 2);
            return flag.startsWith('--') && name.startsWith(flag) ? [inline ?? options[index + 1]] : [];
        });
    const postprocessors = values('--postprocessor');
    if (postprocessors.length !== 1 || postprocessors[0] !== 'fanuc' || values('--operations').length) {
        throw new Error('Bundle export requires --postprocessor fanuc and all saved operations.');
    }
    return {
        args: options.includes('--json') ? args : [...args.slice(0, end), '--json', ...args.slice(end)],
        units: values('--units').at(-1),
    };
}

async function verifyBundleSource(job: Job, bundle: NonNullable<Job['bundle']>, report: unknown) {
    const cwd = job.launcher.cwd ?? job.cwd;
    if (
        !record(report) ||
        typeof report.source !== 'string' ||
        !report.source ||
        !strings(report.files) ||
        !report.files.some((file) => path.resolve(cwd, file) === bundle.program)
    ) {
        throw new Error('MiniCAD did not report the source project and the expected NC output for this bundle.');
    }
    const source = path.isAbsolute(report.source) ? report.source : cwd + path.sep + report.source;
    const [actualPath, expectedPath] = await Promise.all([realpath(source), realpath(bundle.source)]);
    if (path.relative(expectedPath, actualPath) !== '') {
        throw new Error(`Bundle source does not match the MiniCAD postprocess source: ${bundle.source} and ${source}.`);
    }
    // Keep the spelling passed to postprocess so both commands resolve DXF sidecars the same way.
    return report.source;
}

export async function execute(
    jobs: Job[],
    settings: Settings,
    context: RunContext,
    progress: (label: string, completed: number) => void = () => undefined,
    directory?: string,
): Promise<RunResult> {
    const result: RunResult = { status: 'ok', steps: [], files: [] };
    let release: (() => void) | undefined;
    try {
        const planned = await Promise.all(
            jobs.map(async (job) => {
                const { outputs, sourceFolders } = await cliDestinations(
                    job.app,
                    job.args,
                    job.launcher.cwd ?? job.cwd,
                );
                let postprocess: ReturnType<typeof postprocessOptions> | undefined;
                if (job.bundle) {
                    const { program, manifest } = job.bundle;
                    if (
                        !outputs.some(
                            (output) => output.path === program && !output.jsonReport && output.kind === 'file',
                        )
                    ) {
                        throw new Error('Bundle export requires -o pointing to the NC program.');
                    }
                    postprocess = postprocessOptions(job.args);
                    outputs.push({ path: manifest, kind: 'file' });
                }
                if (job.report) {
                    outputs.push({ path: job.report, kind: 'file' });
                }
                return { job, outputs, sourceFolders, postprocess };
            }),
        );
        release = await reserve(
            planned.flatMap((item) => item.outputs),
            planned.flatMap((item) => item.sourceFolders),
        );
        for (const [index, { job, outputs, postprocess }] of planned.entries()) {
            checkCancelled(context.signal);
            progress(
                `${index + 1}/${jobs.length} ${job.app} ${job.args.slice(0, job.app === 'minicad' && ['3d', 'cad', 'cam'].includes(job.args[0]) ? 2 : 1).join(' ')}`,
                index,
            );
            for (const filename of job.inputs ?? []) {
                await stat(filename).catch((error) => {
                    throw new Error(`Input is unavailable: ${filename} (${message(error)})`);
                });
            }
            for (const output of outputs) {
                await requireNew(output);
                await mkdir(path.dirname(output.path), { recursive: true });
            }
            const run = async (job: Job, args = job.args, simulate = false) => {
                const details = await runProcess(job.launcher, args, job.cwd, context, simulate);
                const step: StepResult = { app: job.app, args, ...details };
                result.steps.push(step);
                if (simulate && step.exitCode === 0) {
                    step.simulation = { status: 'submitted', completion: 'unreported' };
                    context.log('[simulation] Request submitted to EGP. Playback completion is unreported.\n');
                }
                checkCancelled(context.signal);
                if (step.exitCode !== 0) {
                    throw new Error(failure(step));
                }
                return step;
            };
            try {
                const launch = useGui(job, settings);
                const step = await run(launch, postprocess?.args ?? launch.args, simulationRequest(job));
                if (job.bundle && postprocess) {
                    const source = await verifyBundleSource(job, job.bundle, step.report);
                    const listArgs = [
                        'cam',
                        'list',
                        '--json',
                        ...(postprocess.units === undefined ? [] : [`--units=${postprocess.units}`]),
                        '--',
                        source,
                    ];
                    const { report } = await run(job, listArgs);
                    checkCancelled(context.signal);
                    await writeSimulationBundle(report, job.bundle.program, job.bundle.manifest);
                }
                if (job.report) {
                    if (step.report === undefined) {
                        throw new Error('The CLI did not return a valid JSON report.');
                    }
                    await writeFile(job.report, JSON.stringify(step.report, null, 2) + '\n', {
                        encoding: 'utf8',
                        flag: 'wx',
                    });
                }
                if (step.report === undefined) {
                    const json = outputs.find((output) => output.jsonReport);
                    if (json) {
                        step.report = JSON.parse((await readFile(json.path, 'utf8')).replace(/^\uFEFF/, ''));
                    }
                }
                for (const output of outputs) {
                    if (output.sidecar) {
                        continue;
                    }
                    const info = await stat(output.path).catch(() => undefined);
                    if (!info || (output.kind === 'directory' ? !info.isDirectory() : !info.isFile())) {
                        throw new Error(`The CLI finished without creating the expected result: ${output.path}`);
                    }
                }
            } finally {
                const files = (await Promise.all(outputs.map(collect))).flat();
                result.files.push(...files.filter((file) => !result.files.includes(file)));
                for (const file of files) {
                    context.log(`[output] ${file}\n`);
                }
            }
        }
    } catch (error) {
        result.status = context.signal.aborted ? 'cancelled' : 'error';
        result.error = message(error);
        context.log(`[${result.status}] ${result.error}\n`);
    } finally {
        release?.();
    }
    if (
        directory &&
        (await stat(directory).then(
            (info) => info.isDirectory(),
            () => false,
        ))
    ) {
        result.runDirectory = directory;
    }
    return result;
}

export function rawJob(app: App, args: string[], settings: Settings, cwd?: string): Job {
    return {
        app,
        args,
        launcher: settings.launchers[app],
        cwd: cwd ? path.resolve(settings.workspaceFolder, cwd) : settings.workingDirectory,
    };
}
