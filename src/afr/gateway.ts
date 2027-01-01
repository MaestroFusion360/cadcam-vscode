import { link, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { validateScene } from '../catalog/opCatalog';
import { record, reportFromStdout, type ProcessResult } from '../core/model';
import type { SceneQuery } from '../minicad/sceneWorker';
import { assertWithinRoots } from '../workflow/destinations';
import { occtRequest, type SolidRequest } from './node';

type Roots = readonly string[] | undefined;

export function usesNativeHistory(recipe: Record<string, unknown>) {
    return (
        Array.isArray(recipe.actions) &&
        recipe.actions.some((action: unknown) => record(action) && action.op === 'resolve')
    );
}

async function load(file: string, source: boolean, roots: Roots, signal: AbortSignal) {
    signal.throwIfAborted();
    if (roots) await assertWithinRoots(roots, [file]);
    const recipe = source
        ? { version: 1, objects: [{ name: path.parse(file).name, source: file }] }
        : (JSON.parse((await readFile(file, { encoding: 'utf8', signal })).replace(/^\uFEFF/, '')) as unknown);
    const errors = validateScene(recipe);
    if (errors.length) throw Error(errors.join('\n'));
    if (!record(recipe) || !Array.isArray(recipe.objects)) throw Error('Invalid scene recipe.');
    const imports: string[] = [];
    for (const spec of recipe.objects) {
        if (!record(spec)) throw Error('Invalid body.');
        if (typeof spec.source === 'string') {
            const target = path.isAbsolute(spec.source) ? spec.source : path.dirname(file) + path.sep + spec.source;
            if (roots) await assertWithinRoots(roots, [target]);
            spec.source = path.resolve(target);
            imports.push(String(spec.source));
        }
    }
    // MiniCAD owns its persistent topology history. Never approximate a history
    // reference with the current face number after a boolean or fillet.
    const native = usesNativeHistory(recipe);
    return { recipe, imports, native };
}

export async function sceneQuery(q: SceneQuery, signal: AbortSignal, roots?: Roots) {
    if (q.method !== 'preview' && q.method !== 'stats' && q.method !== 'topology') return;
    const file = path.resolve('source' in q ? q.source : q.scene);
    const { recipe, native } = await load(file, 'source' in q, roots, signal);
    if (native) return;
    return occtRequest({ ...q, file, recipe }, signal);
}

function argumentsForScene(args: string[], cwd: string, exportModel: boolean) {
    if (args[0] !== '3d') return;
    const method = args[1] === 'apply' && exportModel ? 'export' : args[1];
    if (
        method !== 'stats' &&
        method !== 'topology' &&
        method !== 'select' &&
        method !== 'measure' &&
        method !== 'export'
    )
        return;
    const values = new Map<string, string>();
    const positional: string[] = [];
    for (let i = 2; i < args.length; i++) {
        const token = args[i];
        if (token === '--') {
            positional.push(...args.slice(i + 1));
            break;
        }
        if (!token.startsWith('-')) {
            positional.push(token);
            continue;
        }
        const [option] = token.split('=');
        const key = option === '-o' ? '--output' : option;
        if (values.has(key)) throw Error('Duplicate argument ' + key);
        if (['--json', '--all', '--visible-only', '--overwrite'].includes(token)) values.set(key, 'true');
        else if (['--object', '--source', '--output', '--query', '--kind'].includes(key)) {
            const value = token.includes('=') ? token.slice(option.length + 1) : args[++i];
            if (!value) throw Error('Missing ' + key);
            values.set(key, value);
        } else return;
    }
    const source = values.get('--source');
    if (positional.length !== (source ? 0 : 1)) throw Error('Specify one scene or model.');
    const file = path.resolve(cwd, source ?? positional[0]);
    const object = values.get('--object');
    const output = values.get('--output');
    const kind = values.get('--kind');
    if (kind && !['vertex', 'edge', 'face'].includes(kind)) throw Error('Unknown topology kind.');
    if (method === 'export' && (!output || !/\.(step|stp|stl)$/i.test(output))) return;
    if (method !== 'export' && (output || values.has('--all') || values.has('--visible-only'))) return;
    if (object && values.has('--all')) throw Error('Use either --object or --all.');
    const query = values.get('--query');
    return {
        method,
        file,
        object,
        kind,
        source: !!source,
        query,
        visibleOnly: values.has('--visible-only'),
        output: output && path.resolve(cwd, output),
        overwrite: values.has('--overwrite'),
    } as const;
}

export async function exportSceneStep(recipe: Record<string, unknown>, target: string, signal: AbortSignal) {
    if (!/\.st(?:e)?p$/i.test(target)) throw Error('Choose a STEP or STP file.');
    const errors = validateScene(recipe);
    if (errors.length) throw Error(errors.join('\n'));
    if (usesNativeHistory(recipe)) throw Error('A scene recipe with resolve actions must be exported by MiniCAD.');
    if (
        Array.isArray(recipe.objects) &&
        recipe.objects.some(
            (b: unknown) => record(b) && typeof b.source === 'string' && !path.relative(b.source, target),
        )
    )
        throw Error('Cannot replace the input model.');
    const result = await occtRequest<{ data: string }>(
        { method: 'export', format: 'step', visibleOnly: true, recipe, file: target },
        signal,
    );
    await writeExport(target, result.data, true, signal);
}

async function writeExport(target: string, data: Uint8Array | string, overwrite: boolean, signal: AbortSignal) {
    const staging = await mkdtemp(path.join(path.dirname(target), '.cadcam-'));
    const file = path.join(staging, 'model');
    try {
        await writeFile(file, data, { signal, flag: 'wx' });
        signal.throwIfAborted();
        if (overwrite) await rename(file, target);
        else await link(file, target);
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
}

export async function runSolidJob(
    args: string[],
    cwd: string,
    roots: Roots,
    signal: AbortSignal,
    exportModel = false,
): Promise<ProcessResult | undefined> {
    const options = argumentsForScene(args, cwd, exportModel);
    if (!options) return;
    const { file, source, output, overwrite, ...rest } = options;
    const { recipe, native, imports } = await load(file, source, roots, signal);
    if (native) return;
    let query: unknown;
    if (rest.method === 'select' || rest.method === 'measure') {
        if (!rest.query) throw Error('Supply a topology or measurement query.');
        let text = rest.query;
        if (!text.trimStart().startsWith('{')) {
            const input = path.resolve(cwd, text);
            if (roots) await assertWithinRoots(roots, [input]);
            text = await readFile(input, { encoding: 'utf8', signal });
        }
        query = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (!record(query)) throw Error('Invalid query.');
    }
    const request: SolidRequest = { ...rest, file, recipe, query };
    let report: unknown;
    if (output) {
        if (roots) await assertWithinRoots(roots, [output]);
        if ([file, ...imports].some((f) => !path.relative(f, output))) throw Error('Cannot replace the input model.');
        request.format = /\.stl$/i.test(output) ? 'stl' : 'step';
        const result = await occtRequest<{ data: Uint8Array | string; report: object }>(request, signal);
        await writeExport(output, result.data, overwrite, signal);
        report = { ...result.report, output };
    } else report = await occtRequest(request, signal);
    return {
        exitCode: 0,
        signal: null,
        stdout: JSON.stringify(report) + '\n',
        stderr: '',
        report,
        [reportFromStdout]: true,
    };
}
