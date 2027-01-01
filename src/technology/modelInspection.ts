import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import type { Invocation } from '../commands/commands';
import { record, strings, type RunResult, type Settings } from '../core/model';
import { assertWithinRoots } from '../workflow/destinations';
import { forAgent, compactReport } from '../workflow/agentResult';
import { stepInspection } from '../afr/node';
import { matchTop } from './topContours';

export const views = ['TOP', 'BOTTOM', 'FRONT', 'BACK', 'LEFT', 'RIGHT', 'SECTION_X', 'SECTION_Y', 'SECTION_Z'];
type Run = (name: string, request: Invocation) => Promise<RunResult>;

// Keep each projection in a distinct DXF. Handles are local to that view.
export async function inspectModel(input: Record<string, unknown>, settings: Settings, run: Run, signal?: AbortSignal) {
    if (typeof input.source !== 'string' || !/\.(step|stp|stl)$/i.test(input.source))
        throw Error('Supply a STEP, STP or STL model.');
    const source = path.resolve(settings.workspaceFolder, input.source);
    const step = /\.st(?:e)?p$/i.test(source);
    if (
        input.heightPoints !== undefined &&
        (!step ||
            !Array.isArray(input.heightPoints) ||
            input.heightPoints.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)))
    )
        throw Error('Supply heightPoints as [x, y] pairs for a STEP file.');
    if (
        input.includeTopology !== undefined &&
        (typeof input.includeTopology !== 'boolean' || (!step && input.includeTopology))
    )
        throw Error('Use includeTopology only for STEP files.');
    const requested = input.views ?? [];
    if (
        !strings(requested) ||
        requested.some((v) => !views.includes(v)) ||
        new Set(requested).size !== requested.length
    )
        throw Error('Choose distinct model views.');
    if (requested.length && !(typeof input.outputDirectory === 'string' && input.outputDirectory.trim()))
        throw Error('Choose a new directory for the requested views.');
    const directory = path.resolve(settings.workspaceFolder, String(input.outputDirectory ?? ''));
    if (settings.allowedRoots)
        await assertWithinRoots(settings.allowedRoots, [source, ...(requested.length ? [directory] : [])]);
    const workspaceFolder = settings.workspaceFolder;
    const result = await run('minicad.3d.stats', {
        workspaceFolder,
        openPreview: false,
        options: { source, json: true },
    });
    if (result.status !== 'ok') return forAgent(result);
    if (requested.length) await mkdir(directory);
    const projections = [];
    let top: { output: string; contours: unknown[] } | undefined;
    for (const view of requested) {
        const output = path.join(directory, view + '.dxf');
        const exported = await run('minicad.3d.apply', {
            workspaceFolder,
            openPreview: false,
            options: { source, output, views: [view], json: true },
        });
        if (exported.status !== 'ok') return { ...forAgent(exported), view, projections };
        const inspected = await run('minicad.inspect', {
            workspaceFolder,
            openPreview: false,
            options: { source: output, geometry: true, json: true },
        });
        if (inspected.status !== 'ok') return { ...forAgent(inspected), view, projections };
        const report = inspected.steps[0]?.report;
        if (!record(report) || !Array.isArray(report.contour_details))
            return {
                status: 'error',
                view,
                output,
                projections,
                error: 'Missing contour_details. Inspect the exported drawing.',
            };
        const contours = report.contour_details;
        if (view === 'TOP') top = { output, contours };
        projections.push({
            view,
            output,
            total: contours.length,
            closed: contours.filter((c) => record(c) && c.closed === true).length,
            report: forAgent(inspected).steps[0].report,
        });
    }
    const heightMap = step
        ? await stepInspection(source, input.heightPoints, input.includeTopology === true, signal)
        : undefined;
    const topMatches = heightMap && top ? await matchTop(heightMap, top.output, top.contours) : undefined;
    return {
        status: 'ok',
        source,
        stats: forAgent(result).steps[0]?.report,
        ...(heightMap ? { heightMap: compactReport({ ...heightMap, topMatches }) } : {}),
        projections,
        guidance: heightMap
            ? 'Read heightMap regions, outer/inner contour IDs, features and unresolved faces. Coordinates are model mm. Heights are geometric, not tool paths. Check approach and hidden geometry. Use only complete matched TOP DXF handles for CAM. Page large maps with readReport paths /regions, /contours, /features and /topMatches.'
            : 'Call cadcam_agent_guide for the universal algorithm and defaults. Build the XY feature map of holes, pockets, slots and steps with measured depths from TOP plus side/section views; use TOP handles for CAM. Use complete contour handle groups from one view per setup. Check hidden edges, scale, depth, stock, origin, tolerances and clamping independently. Account for every contour as machined, excluded or unresolved. Page large reports with readReport.',
    };
}

export function coverage(groups: unknown, features: unknown[]) {
    if (groups === undefined) return undefined;
    if (!Array.isArray(groups) || !groups.length) throw Error('Supply contour_details from one inspected view.');
    const expected = new Map<string, boolean>();
    const key = (a: string[]) => JSON.stringify([...new Set(a.map((h) => h.toUpperCase()))].sort());
    for (const group of groups) {
        if (!record(group) || !strings(group.handles) || !group.handles.length || group.handles.some((h) => !h.trim()))
            throw Error('Missing contour handles.');
        expected.set(key(group.handles), group.closed === true);
    }
    const used = new Set<string>();
    for (const feature of features) {
        if (!record(feature) || feature.handles === undefined) continue;
        if (!strings(feature.handles) || !expected.has(key(feature.handles)))
            throw Error('Unknown or incomplete contour group for ' + feature.id);
        used.add(key(feature.handles));
    }
    return {
        total: expected.size,
        assigned: used.size,
        unassigned: [...expected.keys()].filter((k) => !used.has(k)).map((k) => JSON.parse(k)),
        open: [...expected].filter(([, closed]) => !closed).map(([k]) => JSON.parse(k)),
    };
}
