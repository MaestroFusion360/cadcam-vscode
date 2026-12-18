import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from './localization';
import { record } from './model';

const axes = ['xmin', 'xmax', 'ymin', 'ymax', 'zmin', 'zmax'];
const profiles: Record<string, Record<string, string>> = {
    chamfer_mill: { tipDiameter: 'tip_diameter', chamferAngle: 'tool_angle' },
    drill: { tipAngle: 'tip_angle' },
    taper_ball_mill: { taperAngle: 'taper_angle' },
    thread_mill: {
        threadRootDiameter: 'thread_root_diameter',
        threadAngle: 'thread_angle',
        threadTipWidth: 'thread_tip_width',
    },
};

function toolRecord(tool: Record<string, unknown>) {
    if (typeof tool.type !== 'string') {
        throw new Error(t('MiniCAD reported an invalid tool type for T{0}.', String(tool.number)));
    }
    const geometry: Record<string, unknown> = {
        number: tool.number,
        name: tool.name,
        h: tool.h,
        d: tool.d,
        type: tool.type,
        diameter: tool.diameter,
        length: tool.length,
        fluteLength: tool.flute_length,
        bodyLength: tool.body_length,
        shankDiameter: tool.shank_diameter,
        cornerRadius: ['mill_ball', 'mill_bull'].includes(tool.type) ? tool.corner_radius : 0,
    };
    for (const [field, source] of Object.entries(profiles[tool.type] ?? {})) {
        geometry[field] = tool[source];
    }
    if (tool.type === 'thread_mill') {
        geometry.threadProfile = 'single_form';
    }
    return geometry;
}

// Serialize the public EGP v2 exchange format using data from MiniCAD's CLI.
// EGP checks the program, tools, coordinates and file hashes when it reads the bundle.
export async function writeSimulationBundle(report: unknown, program: string, manifest: string) {
    if (path.dirname(program) !== path.dirname(manifest) || path.extname(program).toLowerCase() !== '.nc') {
        throw new Error(t('The simulation manifest must be next to the .nc program.'));
    }
    if (
        !record(report) ||
        !record(report.setup) ||
        !Array.isArray(report.setup.stock) ||
        report.setup.stock.length !== axes.length ||
        !Array.isArray(report.operations) ||
        !Array.isArray(report.tools)
    ) {
        throw new Error(t('Simulation requires saved MiniCAD Setup, stock bounds, and tools from cam list --json.'));
    }
    const { setup, operations, tools } = report;
    const stock = setup.stock as number[];
    if (
        setup.machine !== 'milling' ||
        setup.lcs !== 'wcs' ||
        !operations.length ||
        operations.some(
            (operation) =>
                !record(operation) ||
                operation.lcs !== 'wcs' ||
                String(operation.kind).startsWith('turn_') ||
                operation.kind === 'cutting',
        )
    ) {
        throw new Error(
            t(
                'Automatic exchange requires a milling Setup and operations in WCS. Use Simulate NC with an existing bundle for other supported projects.',
            ),
        );
    }
    const wcs = setup.wcs;
    if (
        typeof wcs !== 'string' ||
        !/^G5[4-9]$/.test(wcs) ||
        stock.some((value) => !Number.isFinite(value)) ||
        [0, 2, 4].some((index) => stock[index] >= stock[index + 1])
    ) {
        throw new Error(t('MiniCAD Setup must supply valid stock bounds and a G54–G59 coordinate system.'));
    }
    const used = new Set(operations.map((operation) => operation.parameters?.tool));
    if (used.has(undefined) || used.has(null)) {
        throw new Error(t('MiniCAD operation does not specify a tool.'));
    }
    const selected = tools.filter((tool) => record(tool) && used.has(tool.number)).map(toolRecord);
    if (selected.length !== used.size) {
        throw new Error(t('MiniCAD did not report every tool referenced by the program.'));
    }
    const nc = path.basename(program);
    const sha256 = createHash('sha256')
        .update(await readFile(program))
        .digest('hex');
    const bundle = {
        version: 2,
        dialect: 'fanuc_mill',
        units: 'mm',
        nc,
        stock: Object.fromEntries(axes.map((axis, index) => [axis, stock[index]])),
        ...(setup.milling_cylinder == null ? {} : { millingCylinder: setup.milling_cylinder }),
        coordinates: { wcs, x: 0, y: 0, z: 0 },
        tools: selected,
        sha256: { [nc]: sha256 },
    };
    await writeFile(manifest, JSON.stringify(bundle, null, 2) + '\n', {
        encoding: 'utf8',
        flag: 'wx',
    });
    if (Array.isArray(setup.milling_cylinder)) {
        return t(
            'Cylindrical milling stock requires an EGP build supporting millingCylinder. Older versions use the bounding box.',
        );
    }
}
