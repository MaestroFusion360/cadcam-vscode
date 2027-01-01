import { runSolidJob } from '../afr/gateway';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { ArtifactCollector, resultStat, uniquePaths } from './artifactCollector';
import * as path from 'node:path';
import { assertWithinRoots, cliDestinations, outerDestinations, reserve } from './destinations';
import { manifestLanguage, resolveEgpLanguage } from '../egp/egp';
import { nativeCommandForArgv, nativePaths } from '../commands/nativeCommands';
import { t } from '../core/localization';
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
} from '../core/model';
import { expand } from '../recipes/presets';
import { RunContext, checkCancelled, launchProgram, runProcess } from '../runtime/processRunner';
import { resolveWorkingDirectory } from '../config/settings';
import { verificationResult, writeSimulationBundle } from '../egp/simulation';

export interface Prompts {
    input(field: PathField): Promise<string | undefined>;
    parameter(field: Parameter): Promise<string | undefined>;
    output(field: PathField, suggested: string): Promise<string | undefined>;
    outputDirectory(suggested: string): Promise<string | undefined>;
}

export interface Job {
    app: App;
    args: string[];
    cwd: string;
    launcher: Launcher;
    inputs?: string[];
    report?: string;
    overwrite?: boolean;
    bundle?: { source: string; program: string; manifest: string };
    prepared?: boolean;
    occtExport?: boolean;
}

export async function preparePreset(
    preset: Preset,
    settings: Settings,
    options: RunOptions,
    prompts?: Prompts,
    suggestOutput?: (variables: Readonly<Record<string, string>>) => Promise<string>,
) {
    if (!preset.steps.length) {
        throw new Error(t('Scenario "{0}" has no steps.', preset.name));
    }
    const workspace = settings.workspaceFolder;
    const workingDirectory = resolveWorkingDirectory(settings, options.cwd);
    const outputDirectory = (cwd: string) =>
        options.outputDirectory
            ? path.resolve(workingDirectory, options.outputDirectory)
            : settings.outputDirectory || cwd;
    let directory = outputDirectory(workingDirectory);
    const variables: Record<string, string> = Object.assign(Object.create(null), {
        workspaceFolder: workspace,
        outputDirectory: directory,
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
                throw new Error(t('Unknown or invalid field {0} for {1}.', key, preset.name));
            }
        }
    }
    for (const [key, field] of Object.entries(preset.parameters ?? {})) {
        const prompt = prompts && field.prompt !== false;
        const value = Object.hasOwn(parameterValues, key)
            ? parameterValues[key]
            : prompt
              ? await prompts.parameter(field)
              : (field.default ?? (field.optional ? '' : undefined));
        if (value === undefined && prompt) {
            return;
        }
        if (
            value === undefined ||
            (!value && !field.optional) ||
            (value && field.choices && !field.choices.includes(value))
        ) {
            throw new Error(t('Supply a valid value for {0}.', field.label));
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
            throw new Error(t('Supply the input {0} ({1}).', key, field.label));
        }
        variables[key] = value ? path.resolve(workingDirectory, value) : '';
    }
    // A preset cwd can determine the default output folder unless it refers to an output itself.
    const cwdTemplate = options.cwd ? undefined : preset.cwd;
    const defaultCwd =
        cwdTemplate &&
        [...cwdTemplate.matchAll(/\$\{([\w-]+)\}/g)].every(
            ([, key]) => key !== 'outputDirectory' && key !== 'runDirectory' && Object.hasOwn(variables, key),
        )
            ? path.resolve(workspace, expand(cwdTemplate, variables))
            : workingDirectory;
    directory = outputDirectory(defaultCwd);
    const fields = Object.entries(preset.outputs ?? {});
    const missing = fields.filter(([key]) => !Object.hasOwn(outputValues, key));
    if (prompts && !options.outputDirectory && missing.length > 1) {
        const selected = await prompts.outputDirectory(directory);
        if (selected === undefined) {
            return;
        }
        directory = path.resolve(directory, selected);
    }
    variables.outputDirectory = directory;
    variables.runDirectory = directory;
    for (const [key, field] of fields) {
        let value: string | undefined = outputValues[key];
        if (!Object.hasOwn(outputValues, key)) {
            const name = suggestOutput ? await suggestOutput(variables) : expand(field.path ?? key, variables);
            const suggested = path.resolve(directory, name);
            value =
                prompts && !options.outputDirectory && missing.length === 1
                    ? await prompts.output(field, suggested)
                    : suggested;
        }
        if (value === undefined) {
            return;
        }
        if (!value && !field.optional) {
            throw new Error(t('Supply the output {0} ({1}).', key, field.label));
        }
        variables[key] = value ? path.resolve(workingDirectory, value) : '';
    }
    const cwd = cwdTemplate ? path.resolve(workspace, expand(cwdTemplate, variables)) : defaultCwd;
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
                    throw new Error(t('Unknown preset variable {0}.', arg.when));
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
            prepared: true,
            report: step.report && stepPath(step.report),
            inputs: step.inputs
                ?.map((value) => expand(value, variables))
                .filter(Boolean)
                .map((value) => path.resolve(actualCwd, value)),
        };
    });
    const [only] = fields;
    if (fields.length === 1 && variables[only[0]]) {
        const output = variables[only[0]];
        directory = only[1].kind === 'directory' ? output : path.dirname(output);
    }
    const resolved: RunOptions = {
        cwd: options.cwd ? workingDirectory : undefined,
        inputs: Object.fromEntries(Object.keys(preset.inputs ?? {}).map((key) => [key, variables[key]])),
        outputs: Object.fromEntries(fields.map(([key]) => [key, variables[key]])),
        parameters: Object.fromEntries(Object.keys(preset.parameters ?? {}).map((key) => [key, variables[key]])),
        outputDirectory: variables.outputDirectory,
    };
    return { jobs, directory, resolved };
}

async function simulationDesktop(job: Job, settings: Settings): Promise<Job | undefined> {
    const gui = settings.gui.egp;
    if (
        !job.prepared ||
        job.app !== 'egp' ||
        job.args[0] !== 'simulate' ||
        !gui ||
        job.report ||
        simulationVerification(job)
    ) {
        return;
    }
    // Keep Auto on the CLI so EGP can validate the bundle before starting its desktop app.
    const [, source, ...options] = job.args;
    if (!source || source.startsWith('-') || ![2, 4].includes(options.length)) {
        return;
    }
    const parameters = new Map<string, string>();
    for (let index = 0; index < options.length; index += 2) {
        const [flag, value] = options.slice(index, index + 2);
        if (!['--lang', '--bundle'].includes(flag) || !value || value.startsWith('-') || parameters.has(flag)) {
            return;
        }
        parameters.set(flag, value);
    }
    const language = parameters.get('--lang');
    if (language !== 'fanuc_mill' && language !== 'fanuc_turn') {
        return;
    }
    const cwd = job.launcher.cwd ?? job.cwd;
    const bundle = parameters.get('--bundle');
    const program = path.resolve(cwd, source);
    const manifest = bundle && path.resolve(cwd, bundle);
    if (manifest) {
        const dialect = await manifestLanguage(manifest);
        if (dialect !== language) {
            throw new Error(t('The EGP simulation manifest requires {0}.', dialect));
        }
    }
    return {
        ...job,
        launcher: gui,
        args: ['--simulate', program, '--lang', language, ...(manifest ? ['--bundle', manifest] : [])],
        inputs: [...new Set([...(job.inputs ?? []), program, ...(manifest ? [manifest] : [])])],
    };
}

function failure(step: StepResult) {
    const details =
        record(step.report) && typeof step.report.error === 'string'
            ? step.report.error
            : (step.stderr.trim() || step.stdout.trim()).split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
    const status = step.signal ?? t('exit {0}', String(step.exitCode));
    return (
        t('{0} {1} failed ({2}).', step.app, step.args[0] ?? '', status) + (details ? ' ' + details.slice(0, 300) : '')
    );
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

function simulationVerification(job: Job) {
    const options = job.args.slice(1, job.args.includes('--') ? job.args.indexOf('--') : undefined);
    return simulationRequest(job) && options.some((arg) => arg.startsWith('--') && '--verify'.startsWith(arg));
}

function postprocessOptions(args: string[]) {
    const separator = args.indexOf('--');
    const end = separator < 0 ? args.length : separator;
    const options = args.slice(2, end);
    const values = (name: string) =>
        options.flatMap((arg, index) => {
            const equal = arg.indexOf('=');
            const flag = equal < 0 ? arg : arg.slice(0, equal);
            const inline = equal < 0 ? undefined : arg.slice(equal + 1);
            return flag.startsWith('--') && name.startsWith(flag) ? [inline ?? options[index + 1]] : [];
        });
    const postprocessors = values('--postprocessor');
    if (postprocessors.length !== 1 || postprocessors[0] !== 'fanuc' || values('--operations').length) {
        throw new Error(t('Bundle export requires --postprocessor fanuc and all saved operations.'));
    }
    return {
        args: options.includes('--json') ? args : [...args.slice(0, end), '--json', ...args.slice(end)],
        units: values('--units').at(-1),
    };
}

// DXF geometry and its optional CAM sidecar form a single project revision.
async function bundleRevision(source: string) {
    const files = [source];
    if (/\.dxf$/i.test(source)) files.push(source.slice(0, -4) + '.cam.json');
    return Promise.all(
        files.map(async (file, index) => {
            try {
                return createHash('sha256')
                    .update(await readFile(file))
                    .digest('hex');
            } catch (error) {
                if (index && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
                throw error;
            }
        }),
    );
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
        throw new Error(t('MiniCAD did not report the source project and the expected NC output for this bundle.'));
    }
    const source = path.isAbsolute(report.source) ? report.source : cwd + path.sep + report.source;
    const [actualPath, expectedPath] = await Promise.all([realpath(source), realpath(bundle.source)]);
    if (path.relative(expectedPath, actualPath) !== '') {
        throw new Error(
            t('Bundle source does not match the MiniCAD postprocess source: {0} and {1}.', bundle.source, source),
        );
    }
    // Keep the spelling passed to postprocess so both commands resolve DXF sidecars the same way.
    return report.source;
}

export async function planJob(job: Job, settings: Settings) {
    const cwd = job.launcher.cwd ?? job.cwd;
    const { outputs, sourceFolders } = await cliDestinations(job.app, job.args, cwd);
    const existing = await Promise.all(outputs.map((output) => resultStat(output.path)));
    if (existing.some(Boolean)) {
        const native = nativeCommandForArgv(job.app, job.args)?.command;
        if (native?.arguments.some((argument) => argument.flags?.includes('--overwrite'))) {
            const separator = job.args.indexOf('--');
            const end = separator < 0 ? job.args.length : separator;
            if (!job.args.slice(0, end).includes('--overwrite')) {
                job.args = [...job.args.slice(0, end), '--overwrite', ...job.args.slice(end)];
            }
        }
        job.overwrite = true;
    }
    if (settings.allowedRoots) {
        // Preserve native path spelling when checking symlink/.. traversal.
        const absolute = (value: string) => (path.isAbsolute(value) ? value : cwd + path.sep + value);
        await assertWithinRoots(settings.allowedRoots, [
            cwd,
            job.cwd,
            ...(job.inputs ?? []),
            ...nativePaths(job.app, job.args).map(absolute),
            ...outputs.map((output) => output.path),
            ...(job.report ? [job.report] : []),
            ...Object.values(job.bundle ?? {}),
        ]);
    }

    let postprocess: ReturnType<typeof postprocessOptions> | undefined;
    if (job.bundle) {
        const { program, manifest } = job.bundle;
        if (!outputs.some((output) => output.path === program && !output.jsonReport && output.kind === 'file')) {
            throw new Error(t('Bundle export requires -o pointing to the NC program.'));
        }
        postprocess = postprocessOptions(job.args);
        outputs.push({ path: manifest, kind: 'file' });
    }
    if (job.report) {
        outputs.push({ path: job.report, kind: 'file' });
    }
    return { job, outputs, sourceFolders, postprocess };
}

export interface WorkflowObserver {
    beforeJob?(job: Job, signal: AbortSignal): Promise<void>;
    afterJob?(files: string[], signal: AbortSignal): Promise<void>;
}

export async function execute(
    jobs: Job[],
    settings: Settings,
    context: RunContext,
    progress: (label: string, completed: number) => void = () => undefined,
    directory?: string,
    observer?: WorkflowObserver,
): Promise<RunResult> {
    const result: RunResult = { status: 'ok', steps: [], files: [] };
    let currentJob: string | undefined;
    let release: (() => void) | undefined;
    try {
        const planned = await Promise.all(jobs.map((job) => planJob(job, settings)));
        release = await reserve(
            planned.flatMap((item) => outerDestinations(item.outputs)),
            planned.flatMap((item) => item.sourceFolders),
        );
        for (const [index, { job, outputs, postprocess }] of planned.entries()) {
            checkCancelled(context.signal);
            const label = `${index + 1}/${jobs.length} ${job.app} ${job.args.slice(0, job.app === 'minicad' && ['3d', 'cad', 'cam'].includes(job.args[0]) ? 2 : 1).join(' ')}`;
            currentJob = label;
            progress(label, index);
            const desktop = await simulationDesktop(job, settings);
            const launch = desktop ?? job;
            for (const filename of launch.inputs ?? []) {
                await stat(filename).catch((error) => {
                    throw new Error(t('Input is unavailable: {0} ({1})', filename, message(error)));
                });
            }
            for (const output of outerDestinations(outputs)) {
                await mkdir(path.dirname(output.path), { recursive: true });
            }
            await observer?.beforeJob?.(job, context.signal);
            checkCancelled(context.signal);
            const artifacts = new ArtifactCollector();
            await artifacts.snapshot(outputs);
            let jobFiles: string[] = [];
            const collected = new Map<(typeof outputs)[number], Promise<string[]>>();
            const collect = (output: (typeof outputs)[number]) => {
                const pending = collected.get(output) ?? artifacts.collect(output);
                collected.set(output, pending);
                return pending;
            };
            const run = async (job: Job, args = job.args, mode?: 'desktop' | 'simulation' | 'verification') => {
                const start = performance.now();
                const local =
                    !mode && job.app === 'minicad'
                        ? await runSolidJob(
                              args,
                              job.launcher.cwd ?? job.cwd,
                              settings.allowedRoots,
                              context.signal,
                              job.occtExport,
                          )
                        : undefined;
                const details =
                    local ??
                    (mode === 'desktop'
                        ? await launchProgram(job.launcher, args, job.cwd, context)
                        : await runProcess(job.launcher, args, job.cwd, context, mode === 'simulation'));
                const step: StepResult = {
                    app: job.app,
                    args,
                    ...details,
                    durationMs: Math.round(performance.now() - start),
                };
                result.steps.push(step);
                if (mode === 'desktop' || (mode === 'simulation' && step.exitCode === 0)) {
                    step.simulation = { status: 'submitted', completion: 'unreported' };
                    context.log('[simulation] Request submitted to EGP. Playback completion is unreported.\n');
                }
                checkCancelled(context.signal);
                if (mode === 'verification') {
                    const json = outputs.find((output) => output.jsonReport);
                    if (json && (await collect(json)).length) {
                        step.report = JSON.parse((await readFile(json.path, 'utf8')).replace(/^\uFEFF/, ''));
                    }
                    if (step.report === undefined && step.exitCode !== 0) throw new Error(failure(step));
                    const simulation = await verificationResult(step.report, args, job.launcher.cwd ?? job.cwd);
                    if ('verdict' in simulation && simulation.verdict === 'passed' && step.exitCode !== 0) {
                        throw new Error(t('EGP did not return a valid simulation verification report.'));
                    }
                    step.simulation = simulation;
                    if ('verdict' in simulation) {
                        context.log(
                            `[simulation] EGP verification ${simulation.verdict}; completion: ${simulation.completion}.\n`,
                        );
                    }
                    return step;
                }
                if (mode !== 'desktop' && step.exitCode !== 0) {
                    throw new Error(failure(step));
                }
                return step;
            };
            try {
                const mode = desktop
                    ? 'desktop'
                    : simulationVerification(job)
                      ? 'verification'
                      : simulationRequest(job)
                        ? 'simulation'
                        : undefined;
                const args =
                    !desktop && job.prepared && job.app === 'egp'
                        ? await resolveEgpLanguage(job.args, job.launcher.cwd ?? job.cwd)
                        : (postprocess?.args ?? launch.args);
                const revision = job.bundle ? await bundleRevision(job.bundle.source) : undefined;
                const step = await run(launch, args, mode);
                if (job.bundle && postprocess && revision) {
                    const bundle = job.bundle;
                    const source = await verifyBundleSource(job, bundle, step.report);
                    const checkRevision = async () => {
                        const current = await bundleRevision(bundle.source);
                        if (current.some((hash, i) => hash !== revision[i]))
                            throw new Error(
                                t('The CAM project changed during postprocessing. Generate the program again.'),
                            );
                    };
                    await checkRevision();
                    const listArgs = [
                        'cam',
                        'list',
                        '--json',
                        '--summary',
                        ...(postprocess.units === undefined ? [] : [`--units=${postprocess.units}`]),
                        '--',
                        source,
                    ];
                    const { report } = await run(job, listArgs);
                    checkCancelled(context.signal);
                    await checkRevision();
                    checkCancelled(context.signal);
                    const warning = await writeSimulationBundle(report, job.bundle.program, job.bundle.manifest);
                    if (warning) {
                        (result.warnings ??= []).push(warning);
                        context.log(`[warning] ${warning}\n`);
                    }
                }
                if (job.report) {
                    if (step.report === undefined) {
                        throw new Error(t('The CLI did not return a valid JSON report.'));
                    }
                    await writeFile(job.report, JSON.stringify(step.report, null, 2) + '\n', {
                        encoding: 'utf8',
                        flag: 'w',
                    });
                }
                if (step.report === undefined) {
                    const json = outputs.find((output) => output.jsonReport);
                    if (json) {
                        step.report = JSON.parse((await readFile(json.path, 'utf8')).replace(/^\uFEFF/, ''));
                    }
                }
                if (mode === 'verification' && step.simulation && 'verdict' in step.simulation) {
                    const simulation = step.simulation;
                    if (simulation.verdict !== 'passed') {
                        const issues =
                            record(step.report) && strings(step.report.issues) ? step.report.issues.join(' ') : '';
                        const collision =
                            simulation.collisions === 'detected'
                                ? t('EGP detected rapid tool contact with the modeled stock.')
                                : '';
                        const details = [issues, collision].filter(Boolean).join(' ');
                        throw new Error(
                            t('EGP verification {0}.', simulation.verdict) + (details ? ' ' + details : ''),
                        );
                    }
                    if (step.exitCode !== 0) throw new Error(failure(step));
                }
                for (const output of outputs) {
                    if (output.sidecar) {
                        continue;
                    }
                    const info = await resultStat(output.path);
                    if (
                        !info ||
                        (output.kind === 'directory' ? !info.isDirectory() : !info.isFile()) ||
                        !(await collect(output)).length
                    ) {
                        throw new Error(t('The CLI finished without creating the expected result: {0}', output.path));
                    }
                }
            } finally {
                jobFiles = uniquePaths((await Promise.all(outputs.map(collect))).flat());
                result.files = uniquePaths([...result.files, ...jobFiles]);
                for (const file of jobFiles) {
                    context.log(`[output] ${file}\n`);
                }
            }
            checkCancelled(context.signal);
            await observer?.afterJob?.(jobFiles, context.signal);
            checkCancelled(context.signal);
            progress(label, index + 1);
        }
    } catch (error) {
        result.status = context.signal.aborted ? 'cancelled' : 'error';
        if (currentJob && result.status === 'error') result.failedJob = currentJob;
        result.error = message(error);
        context.log(`[${result.status}] ${result.error}\n`);
    } finally {
        release?.();
    }
    if (
        directory &&
        result.files.some((file) => {
            const relative = path.relative(directory, file);
            return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
        })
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
        cwd: resolveWorkingDirectory(settings, cwd),
        overwrite: (args.includes('--') ? args.slice(0, args.indexOf('--')) : args).includes('--overwrite'),
    };
}
