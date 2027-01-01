const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { runSolidJob, sceneQuery } = require('../out/afr/gateway');

const root = resolve(__dirname, '..');
const launcher = process.env.CADCAM_MINICAD_LAUNCHER ? JSON.parse(process.env.CADCAM_MINICAD_LAUNCHER) : undefined;
const scenarios = [
    { recipe: 'examples/scene-actions.json', object: 'part' },
    { recipe: 'examples/bearing-housing.json', object: 'Housing' },
];
const queries = [
    { name: 'normal +Z', query: { kind: 'face', selector: { kind: 'normal', value: [0, 0, 1] } } },
    { name: 'top +Z', query: { kind: 'face', selector: { kind: 'top', value: [0, 0, 1] } } },
    { name: 'cylinder', query: { kind: 'face', selector: { kind: 'cylinder' } } },
];

// Capture MiniCAD output through files instead of pipes. This works in confined
// Windows runners where anonymous pipes cannot be created, and keeps the test
// independent of the extension's scene worker.
function minicad(directory, args) {
    const stdoutFile = join(directory, 'stdout.json');
    const stderrFile = join(directory, 'stderr.txt');
    const stdout = openSync(stdoutFile, 'w');
    const stderr = openSync(stderrFile, 'w');
    try {
        const result = spawnSync(launcher.path, [...(launcher.args ?? []), ...args], {
            cwd: launcher.cwd ?? root,
            stdio: ['ignore', stdout, stderr],
            encoding: 'utf8',
            timeout: 120000,
            windowsHide: true,
        });
        if (result.error) throw result.error;
        const output = readFileSync(stdoutFile, 'utf8').replace(/^\uFEFF/, '');
        const errors = readFileSync(stderrFile, 'utf8');
        if (result.status !== 0) {
            throw Error(`MiniCAD exited ${result.status} for ${args.join(' ')}: ${errors.trim() || output.trim()}`);
        }
        const report = JSON.parse(output);
        if (report.status !== 'ok') throw Error(report.error ?? 'MiniCAD returned no status.');
        return report;
    } finally {
        closeSync(stdout);
        closeSync(stderr);
    }
}

function close(left, right) {
    return (
        Number.isFinite(left) &&
        Number.isFinite(right) &&
        Math.abs(left - right) <= 1e-6 + 1e-9 * Math.max(Math.abs(left), Math.abs(right))
    );
}

function sortedIndices(value) {
    return Array.isArray(value) ? [...value].sort((a, b) => a - b) : value;
}

test(
    'OCCT and MiniCAD agree on example volumes, bounds, face counts and selections',
    { skip: launcher ? false : 'Set CADCAM_MINICAD_LAUNCHER to compare MiniCAD.' },
    async (t) => {
        const directory = mkdtempSync(join(tmpdir(), 'cadcam-parity-'));
        t.after(() => rmSync(directory, { recursive: true, force: true }));
        const signal = new AbortController().signal;
        const discrepancies = [];
        for (const [index, { recipe, object }] of scenarios.entries()) {
            const scene = join(root, recipe);
            const label = { recipe, object };
            const occt = await sceneQuery({ method: 'stats', scene }, signal);
            const native = minicad(directory, ['3d', 'stats', scene, '--json']);
            const nativeObjects = new Map(native.objects.map((item) => [item.name, item]));
            const occtNames = new Set(occt.objects.map((item) => item.name));
            for (const item of occt.objects) {
                const other = nativeObjects.get(item.name);
                if (!other) {
                    discrepancies.push({ ...label, object: item.name, metric: 'missing in MiniCAD' });
                    continue;
                }
                if (!close(item.volume, other.volume)) {
                    discrepancies.push({
                        ...label,
                        object: item.name,
                        metric: 'volume',
                        occt: item.volume,
                        minicad: other.volume,
                    });
                }
                for (let axis = 0; axis < 3; axis++) {
                    for (let end = 0; end < 2; end++) {
                        if (!close(item.bounds?.[axis]?.[end], other.bounds?.[axis]?.[end])) {
                            discrepancies.push({
                                ...label,
                                object: item.name,
                                metric: `bounds[${axis}][${end}]`,
                                occt: item.bounds?.[axis]?.[end],
                                minicad: other.bounds?.[axis]?.[end],
                            });
                        }
                    }
                }
            }
            for (const name of nativeObjects.keys()) {
                if (!occtNames.has(name)) {
                    discrepancies.push({ ...label, object: name, metric: 'missing in OCCT' });
                }
            }

            const occtTopology = await sceneQuery({ method: 'topology', scene, object, kind: 'face' }, signal);
            const nativeTopology = minicad(directory, [
                '3d',
                'topology',
                scene,
                '--object',
                object,
                '--kind',
                'face',
                '--json',
            ]);
            const occtFaces = occtTopology.faces?.length;
            const nativeFaces = nativeTopology.faces?.length;
            if (occtFaces !== nativeFaces) {
                discrepancies.push({
                    ...label,
                    metric: 'faceCount',
                    occt: occtFaces,
                    minicad: nativeFaces,
                });
            }

            for (const { name, query } of queries) {
                const occtSelection = await runSolidJob(
                    ['3d', 'select', scene, '--object', object, '--query', JSON.stringify(query), '--json'],
                    root,
                    undefined,
                    signal,
                );
                const queryFile = join(directory, `query-${index}.json`);
                writeFileSync(queryFile, JSON.stringify(query));
                const nativeSelection = minicad(directory, [
                    '3d',
                    'select',
                    scene,
                    '--object',
                    object,
                    '--query',
                    queryFile,
                    '--json',
                ]);
                const occtIndices = sortedIndices(occtSelection?.report?.indices);
                const nativeIndices = sortedIndices(nativeSelection.indices);
                if (JSON.stringify(occtIndices) !== JSON.stringify(nativeIndices)) {
                    discrepancies.push({
                        ...label,
                        metric: `selection (${name})`,
                        occt: occtIndices,
                        minicad: nativeIndices,
                    });
                }
            }
        }
        for (const discrepancy of discrepancies) t.diagnostic(JSON.stringify(discrepancy));
        assert.deepEqual(discrepancies, [], 'OCCT and MiniCAD reported different requested metrics.');
    },
);
