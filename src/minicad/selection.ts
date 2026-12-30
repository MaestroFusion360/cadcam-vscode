import { t } from '../core/localization';
import { record, strings } from '../core/model';
import type { Selection } from '../catalog/opCatalog';
export type { Selection } from '../catalog/opCatalog';
import { RecipeCancelled, RecipePrompts, choices, enter, pick, rows, select, textValue } from './recipePrompts';

export interface DrawingInfo {
    layers: { name: string; count: number; types: string[]; visible: boolean; locked: boolean }[];
    contours: { handles: string[]; layer: string; closed: boolean; area?: number; depth?: number; bbox: number[] }[];
}

export function parseDrawingInfo(report: unknown): DrawingInfo {
    if (!record(report) || !Array.isArray(report.layers) || !Array.isArray(report.contour_details)) {
        throw new Error(t('MiniCAD did not return layer and contour information.'));
    }
    return {
        layers: rows(report.layers).flatMap(({ name, count, types, visible, locked }) =>
            typeof name === 'string' && typeof count === 'number' && record(types)
                ? [{ name, count, types: Object.keys(types), visible: visible !== false, locked: locked === true }]
                : [],
        ),
        contours: rows(report.contour_details).flatMap(({ handles, layer, closed, area, bbox, problem, depth }) =>
            strings(handles) && handles.length && typeof layer === 'string' && !problem
                ? [
                      {
                          handles,
                          layer,
                          closed: closed === true,
                          area: typeof area === 'number' ? area : undefined,
                          depth: typeof depth === 'number' ? depth : undefined,
                          bbox: Array.isArray(bbox) ? bbox.filter(Number.isFinite) : [],
                      },
                  ]
                : [],
        ),
    };
}

export async function inspectDrawing(ui: RecipePrompts, source: string) {
    const report = await ui.inspect(['inspect', '--geometry', '--json', '--', source]);
    return { drawing: parseDrawingInfo(report), report };
}

export function contourOptions(drawing: DrawingInfo, closed = false, editable = false) {
    return drawing.contours.filter((contour) => {
        const layer = drawing.layers.find(({ name }) => name === contour.layer);
        return (!closed || contour.closed) && layer?.visible !== false && (!editable || layer?.locked !== true);
    });
}

export async function pickDrawingContours(
    ui: RecipePrompts,
    contours: DrawingInfo['contours'],
    title: string,
    editable = false,
) {
    if (!contours.length) return undefined;
    const groups = contours.map(({ handles }) => handles.map((handle) => handle.toUpperCase()));
    const picked = await ui.selectEntities?.(title, ui.activeFile, { min: 1, groups, editable });
    if (picked === null) throw new RecipeCancelled();
    if (!picked) return undefined;
    const selected = new Set(picked.map(({ handle }) => handle.toUpperCase()));
    const matched = groups.filter((group) => group.some((handle) => selected.has(handle)));
    if (!matched.length || [...selected].some((handle) => !matched.some((group) => group.includes(handle)))) {
        throw new Error(t('MiniCAD found no matching geometry.'));
    }
    return [...new Set(matched.flat())];
}

export async function pickContours(ui: RecipePrompts, contours: DrawingInfo['contours'], title = 'Select profiles') {
    const indexes = await select(
        ui,
        title,
        contours.map((contour, index) => ({
            value: String(index),
            label: t('{0} · Profile {1}', contour.layer, String(index + 1)),
            description: [
                contour.closed ? t('Closed') : t('Open'),
                contour.area === undefined || !contour.closed ? '' : t('{0} mm²', String(Math.abs(contour.area))),
                contour.depth && contour.depth % 2 ? t('Include nested profiles for holes') : '',
                contour.bbox.length ? contour.bbox.map((value) => Number(value.toFixed(3))).join(' / ') : '',
            ]
                .filter(Boolean)
                .join(' · '),
        })),
    );
    return [...new Set(indexes.flatMap((index) => contours[Number(index)].handles))];
}

export function parseHandles(input: string) {
    const handles = input
        .trim()
        .toUpperCase()
        .split(/[\s,]+/);
    if (!handles.every((handle) => /^[\dA-F]+$/.test(handle))) return;
    return [...new Set(handles)];
}

export async function selectGeometry(
    ui: RecipePrompts,
    drawing: DrawingInfo,
    options: { closed?: boolean; editable?: boolean; types?: readonly string[] } = {},
): Promise<Selection> {
    const contours = options.types ? [] : contourOptions(drawing, options.closed, options.editable);
    if (options.closed) {
        const handles = await pickDrawingContours(ui, contours, 'Select closed profiles', options.editable);
        if (handles) return { handles };
    } else {
        const picked = await ui.selectEntities?.('Select geometry', ui.activeFile, {
            min: 1,
            editable: options.editable,
            types: options.types,
        });
        if (picked === null) throw new RecipeCancelled();
        if (picked?.length) return { handles: [...new Set(picked.map(({ handle }) => handle))] };
    }
    const layers = drawing.layers.filter(
        (layer) =>
            layer.visible &&
            (!options.editable || !layer.locked) &&
            (options.types?.length ? layer.types.some((type) => options.types?.includes(type)) : layer.count > 0),
    );
    const methods = choices({
        contours: 'Select profiles',
        layers: 'Select layers and entity types',
        handles: 'Enter entity handles',
    });
    const method = await pick(
        ui,
        'Select geometry',
        methods.filter(({ value }) =>
            value === 'contours' ? contours.length : value === 'layers' ? layers.length : true,
        ),
    );
    if (method === 'contours') return { handles: await pickContours(ui, contours) };
    if (method === 'handles') {
        const value = await enter(ui, 'Entity handles', (value) =>
            parseHandles(value) ? undefined : t('Enter hexadecimal entity handles.'),
        );
        return { handles: parseHandles(value)! };
    }
    const names = await select(
        ui,
        'Select layers',
        layers.map(({ name, count }) => ({
            value: name,
            label: name,
            description: t('{0} entities', String(count)),
        })),
    );
    const offered = [
        ...new Set(layers.filter(({ name }) => names.includes(name)).flatMap(({ types }) => types)),
    ].filter((type) => !options.types || options.types.includes(type));
    const types = offered.length
        ? await pick(ui, 'Entity type filter', [
              { value: '', label: t('All listed types') },
              ...offered.map((type) => ({ value: type, label: type })),
          ])
        : '';
    return { layers: names, ...(types ? { types: [types] } : options.types ? { types: offered } : {}) };
}

export function modelNames(report: unknown) {
    return record(report) && Array.isArray(report.objects)
        ? rows(report.objects)
              .map(({ name }) => textValue(name))
              .filter(Boolean)
        : [];
}
