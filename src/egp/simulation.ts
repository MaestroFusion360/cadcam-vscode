import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from '../core/localization';
import { record, StepResult } from '../core/model';
import { manifestLanguage } from './egp';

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

function turningToolRecord(insert: Record<string, unknown>, name?: string) {
    const { number, shape, application, orientation, nose_radius, insert_length, groove_width, drill_diameter } =
        insert;
    if (
        typeof number !== 'number' ||
        !Number.isInteger(number) ||
        number < 1 ||
        number > 99 ||
        typeof shape !== 'string' ||
        !['diamond_80', 'diamond_35', 'groove', 'thread', 'drill'].includes(shape) ||
        typeof application !== 'string' ||
        !['od', 'id', 'face'].includes(application)
    ) {
        throw new Error(t('MiniCAD reported invalid turning tool geometry.'));
    }
    const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;
    const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
    if (!positive(insert_length) || !nonnegative(nose_radius) || !Number.isInteger(orientation)) {
        throw new Error(t('MiniCAD reported invalid turning tool geometry.'));
    }
    const geometry: Record<string, unknown> = {
        // Fanuc turning Tool 1 uses T0101, whereas milling uses T1.
        number: number * 101,
        name: name || `T${number} ${shape} ${application}`,
        h: 0,
        d: 0,
        type: shape,
    };
    if (shape === 'drill') {
        if (application !== 'id' || orientation !== 2 || !positive(drill_diameter)) {
            throw new Error(t('MiniCAD reported invalid turning tool geometry.'));
        }
        return { ...geometry, diameter: drill_diameter, length: insert_length, tipAngle: 118 };
    }
    Object.assign(geometry, {
        applications: [application],
        tipOrientation: orientation,
        description: `${shape} ${application.toUpperCase()}`,
    });
    if (shape === 'groove') {
        if (!positive(groove_width) || Number(nose_radius) * 2 > Number(groove_width)) {
            throw new Error(t('MiniCAD reported invalid turning tool geometry.'));
        }
        Object.assign(geometry, {
            width: groove_width,
            noseRadius: nose_radius,
            ...(application === 'face' ? { grooveCuttingPlane: 'face' } : {}),
        });
    } else if (shape === 'thread') {
        Object.assign(geometry, {
            insertLength: insert_length,
            threadAngle: 60,
            threadTipWidth: 0.8,
            threadCornerRadius: nose_radius,
        });
    } else {
        Object.assign(geometry, { noseRadius: nose_radius, insertLength: insert_length });
    }
    return geometry;
}

function turningGeometry(setup: Record<string, unknown>, operations: unknown[], table: unknown) {
    const cylinder = setup.turning_stock;
    if (!Array.isArray(cylinder) || cylinder.length !== 4 || cylinder.some((value) => !Number.isFinite(value))) {
        throw new Error(t('MiniCAD Turning Setup must supply valid cylindrical stock.'));
    }
    const [outerDiameter, innerDiameter, length, frontZ] = cylinder as number[];
    const stock = setup.stock;
    const bounds = [
        -outerDiameter / 2,
        outerDiameter / 2,
        -outerDiameter / 2,
        outerDiameter / 2,
        frontZ - length,
        frontZ,
    ];
    if (
        outerDiameter <= innerDiameter ||
        innerDiameter < 0 ||
        length <= 0 ||
        !Array.isArray(stock) ||
        bounds.some((value, index) => Math.abs(value - stock[index]) > 1e-8)
    ) {
        throw new Error(t('MiniCAD Turning Setup must supply valid cylindrical stock.'));
    }
    const names = new Map<number, string>();
    if (Array.isArray(table)) {
        for (const row of table) {
            if (record(row) && typeof row.number === 'number' && typeof row.name === 'string')
                names.set(row.number, row.name);
        }
    }
    const tools = new Map<unknown, Record<string, unknown>>();
    for (const operation of operations) {
        if (!record(operation) || !record(operation.parameters) || !record(operation.parameters.insert)) {
            throw new Error(t('MiniCAD operation does not specify a tool.'));
        }
        const insert = operation.parameters.insert;
        const tool = turningToolRecord(insert, names.get(Number(insert.number)));
        const prior = tools.get(tool.number);
        if (prior && JSON.stringify(prior) !== JSON.stringify(tool)) {
            throw new Error(t('MiniCAD reported conflicting turning tool geometry.'));
        }
        tools.set(tool.number, tool);
    }
    return { turningStock: { outerDiameter, innerDiameter, length, frontZ }, tools: [...tools.values()] };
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
        !Array.isArray(report.operations)
    ) {
        throw new Error(t('Simulation requires saved MiniCAD Setup, stock bounds, and tools from cam list --json.'));
    }
    const { setup, operations, tools } = report;
    const turning = setup.machine === 'turning';
    const stock = setup.stock as number[];
    if (
        (!turning && setup.machine !== 'milling') ||
        setup.lcs !== 'wcs' ||
        !operations.length ||
        operations.some(
            (operation) =>
                !record(operation) ||
                operation.lcs !== 'wcs' ||
                turning !== String(operation.kind).startsWith('turn_') ||
                operation.kind === 'cutting',
        )
    ) {
        throw new Error(t('Automatic exchange requires a milling or turning Setup with matching operations in WCS.'));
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
    let selected: Record<string, unknown>[];
    let turningStock: ReturnType<typeof turningGeometry>['turningStock'] | undefined;
    if (turning) {
        const geometry = turningGeometry(setup, operations, report.turning_tool_table);
        selected = geometry.tools;
        turningStock = geometry.turningStock;
    } else {
        if (!Array.isArray(tools)) throw new Error(t('MiniCAD did not report every tool referenced by the program.'));
        const used = new Set(
            operations.map((operation) =>
                record(operation) && record(operation.parameters) ? operation.parameters.tool : undefined,
            ),
        );
        if (used.has(undefined) || used.has(null)) throw new Error(t('MiniCAD operation does not specify a tool.'));
        selected = tools.filter((tool) => record(tool) && used.has(tool.number)).map(toolRecord);
        if (selected.length !== used.size || new Set(selected.map((tool) => tool.number)).size !== used.size)
            throw new Error(t('MiniCAD did not report every tool referenced by the program.'));
    }
    const nc = path.basename(program);
    const sha256 = createHash('sha256')
        .update(await readFile(program))
        .digest('hex');
    const bundle = {
        version: 2,
        dialect: turning ? 'fanuc_turn' : 'fanuc_mill',
        units: 'mm',
        nc,
        stock: Object.fromEntries(axes.map((axis, index) => [axis, stock[index]])),
        ...(turningStock
            ? { turningStock }
            : setup.milling_cylinder == null
              ? {}
              : { millingCylinder: setup.milling_cylinder }),
        coordinates: { wcs, x: 0, y: 0, z: 0 },
        tools: selected,
        sha256: { [nc]: sha256 },
    };
    await writeFile(manifest, JSON.stringify(bundle, null, 2) + '\n', {
        encoding: 'utf8',
        flag: 'w',
    });
    if (!turning && Array.isArray(setup.milling_cylinder)) {
        return t(
            'Cylindrical milling stock requires an EGP build supporting millingCylinder. Older versions use the bounding box.',
        );
    }
}

// Validate the native result before treating an EGP exit as a completed check.
export async function verificationResult(
    report: unknown,
    args: string[],
    cwd: string,
): Promise<NonNullable<StepResult['simulation']>> {
    const invalid = () => new Error(t('EGP did not return a valid simulation verification report.'));
    if (
        !record(report) ||
        report.kind !== 'egp.simulation.verification' ||
        report.version !== 1 ||
        !record(report.analysis) ||
        !record(report.collisions) ||
        !record(report.stock) ||
        report.collisions.scope !== 'rapid_tool_stock' ||
        (report.completion !== 'complete' && report.completion !== 'incomplete') ||
        (report.verdict !== 'passed' && report.verdict !== 'failed' && report.verdict !== 'inconclusive') ||
        (report.dialect !== 'fanuc_mill' && report.dialect !== 'fanuc_turn') ||
        (report.collisions.status !== 'clear' &&
            report.collisions.status !== 'detected' &&
            report.collisions.status !== 'not_checked') ||
        (report.stock.status !== 'computed' && report.stock.status !== 'not_checked') ||
        typeof report.analysis.ok !== 'boolean' ||
        typeof report.analysis.complete !== 'boolean' ||
        !Array.isArray(report.analysis.diagnostics) ||
        !report.analysis.diagnostics.every(record) ||
        !Array.isArray(report.analysis.review) ||
        !report.analysis.review.every(record) ||
        !Array.isArray(report.issues) ||
        !report.issues.every((item) => typeof item === 'string') ||
        !Array.isArray(report.limitations) ||
        !report.limitations.length ||
        !report.limitations.every((item) => typeof item === 'string')
    ) {
        throw invalid();
    }
    const { analysis, collisions, stock } = report;
    let source: string | undefined;
    let bundle: string | undefined;
    for (let index = 1; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--') {
            source ??= args[index + 1];
            break;
        }
        if (!arg.startsWith('-')) {
            source ??= arg;
            continue;
        }
        const [flag] = arg.split('=', 1);
        if (flag.startsWith('--') && '--verify'.startsWith(flag)) continue;
        if (arg.startsWith('-o') && arg !== '-o' && !arg.startsWith('--')) continue;
        const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++index];
        if (flag.startsWith('--') && '--bundle'.startsWith(flag)) bundle = value;
    }
    const digest = async (filename: string) =>
        createHash('sha256')
            .update(await readFile(path.resolve(cwd, filename)))
            .digest('hex');
    if (
        !source ||
        report.programSha256 !== (await digest(source)) ||
        report.manifestSha256 !== (bundle ? await digest(bundle) : null) ||
        (bundle && report.dialect !== (await manifestLanguage(path.resolve(cwd, bundle))))
    ) {
        throw new Error(t('The EGP verification report does not match the program and manifest.'));
    }
    const computed = stock.status === 'computed';
    const complete = !!bundle && analysis.ok && analysis.complete && computed && collisions.status !== 'not_checked';
    if (
        (report.completion === 'complete') !== complete ||
        (computed &&
            (typeof stock.remainingVolumeMm3 !== 'number' ||
                !Number.isFinite(stock.remainingVolumeMm3) ||
                stock.remainingVolumeMm3 < 0 ||
                !Number.isSafeInteger(analysis.motionCount) ||
                Number(analysis.motionCount) <= 0 ||
                stock.motionsProcessed !== analysis.motionCount ||
                stock.model !==
                    (report.dialect === 'fanuc_turn' ? 'axisymmetric_turning' : 'gpu_milling_heightfield') ||
                typeof stock.initialVolumeMm3 !== 'number' ||
                !Number.isFinite(stock.initialVolumeMm3) ||
                stock.initialVolumeMm3 <= 0 ||
                stock.remainingVolumeMm3 > stock.initialVolumeMm3 + 1e-6 * stock.initialVolumeMm3)) ||
        (report.verdict === 'passed' &&
            (!complete ||
                typeof analysis.programEnd !== 'string' ||
                !analysis.programEnd ||
                (report.issues as unknown[]).length > 0 ||
                collisions.status !== 'clear' ||
                (analysis.diagnostics as Record<string, unknown>[]).some(
                    (item) => item.severity === 'error' || item.severity === 'warning',
                ) ||
                (analysis.review as Record<string, unknown>[]).some(
                    (item) => item.severity === 'error' || item.severity === 'warning',
                ))) ||
        ((collisions.status === 'detected' || !analysis.ok) && report.verdict !== 'failed')
    ) {
        throw invalid();
    }
    return {
        status: complete ? 'completed' : 'incomplete',
        completion: report.completion,
        verdict: report.verdict,
        diagnosticCount: (analysis.diagnostics as unknown[]).length,
        collisions: collisions.status as 'clear' | 'detected' | 'not_checked',
        stock: stock.status as 'computed' | 'not_checked',
        ...(computed ? { remainingVolumeMm3: stock.remainingVolumeMm3 as number } : {}),
    };
}
