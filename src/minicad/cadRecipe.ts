import { t } from '../core/localization';
import { record } from '../core/model';
import { CAD_MAP, CAD_OPERATIONS, HATCH_PATTERNS } from '../catalog/opCatalog';
import {
    EntityPick,
    RecipeCancelled,
    RecipePrompts,
    choices,
    enter,
    integer,
    number,
    numbers,
    pick,
    positive,
    rows,
    textValue,
    yesNo,
} from './recipePrompts';
import { DrawingInfo, inspectDrawing, parseHandles, selectGeometry } from './selection';

export interface CadRecipe {
    version: 1;
    actions: { op: string; [key: string]: unknown }[];
}

const point = async (ui: RecipePrompts, title: string) => {
    const picked = await ui.selectPoints?.(title, 1, ui.activeFile);
    if (picked === null) throw new RecipeCancelled();
    if (picked?.length) return [picked[0].x, picked[0].y];
    return numbers(ui, title, 2);
};
const different = ([x, y]: number[], [a, b]: number[]) => x !== a || y !== b;

async function points(ui: RecipePrompts, title: string, count: number) {
    const picked = await ui.selectPoints?.(title, count, ui.activeFile);
    if (picked === null) throw new RecipeCancelled();
    if (picked && (count === 0 ? picked.length >= 2 : picked.length === count)) {
        return picked.map(({ x, y }) => [x, y]);
    }
    const result: number[][] = [];
    for (let index = 0; index < count; index++) result.push(await point(ui, title));
    return result;
}

async function displacement(ui: RecipePrompts) {
    const picked = await ui.selectPoints?.('Select move start and end', 2, ui.activeFile);
    if (picked === null) throw new RecipeCancelled();
    if (picked?.length === 2) return [picked[1].x - picked[0].x, picked[1].y - picked[0].y];
    return point(ui, 'Displacement (dX dY in mm)');
}

async function targetLayer(ui: RecipePrompts, layers: string[]) {
    return pick(ui, 'Target layer', [
        { value: '', label: t('Use the drawing default') },
        ...layers.map((layer) => ({ value: layer, label: layer })),
    ]);
}

async function edgePicks(ui: RecipePrompts, count: number) {
    const picked = await ui.selectEdges?.(
        count === 1 ? 'Select edge' : 'Select two edges in order',
        count,
        ui.activeFile,
    );
    if (picked === null) throw new RecipeCancelled();
    if (picked !== undefined) {
        if (picked.length !== count) throw new Error(t('Geometry selection is not available for this preview.'));
        return picked.map(edgeFields);
    }
    const picks = [];
    for (let i = 0; i < count; i++) {
        const edge = await ui.selectEntities?.('Select edge', ui.activeFile, { count: 1, min: 1 });
        if (edge === null) throw new RecipeCancelled();
        picks.push(edge?.length ? edgeFields(edge[0]) : await enteredEdge(ui));
    }
    return picks;
}

function edgeFields({ handle, x, y, segment }: EntityPick) {
    return { handle, point: [x, y], ...(segment === undefined ? {} : { segment }) };
}

async function enteredEdge(ui: RecipePrompts) {
    const value = await enter(ui, 'Entity handle for the edge', (value) =>
        parseHandles(value)?.length === 1 ? undefined : t('Enter one hexadecimal handle.'),
    );
    const handle = parseHandles(value)![0];
    const pointOnEdge = await point(ui, 'Point on the kept edge (X Y in mm)');
    const segment = await enter(ui, 'Polyline segment index (empty for a line or arc)', (value) =>
        !value.trim() || (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
            ? undefined
            : t('Enter a nonnegative integer.'),
    );
    return { handle, point: pointOnEdge, ...(segment ? { segment: Number(segment) } : {}) };
}

async function annotation(ui: RecipePrompts, kind: 'requirements' | 'table') {
    if (kind === 'requirements') {
        const items = [await enter(ui, 'Requirement text')];
        while (await yesNo(ui, 'Add another requirement?')) items.push(await enter(ui, 'Requirement text'));
        return { items };
    }
    const cells: string[][] = [];
    do {
        const row = await enter(ui, 'Table row (separate cells with |)', (value) => {
            const count = value.split('|').length;
            return count > 50 || (cells.length && count !== cells[0].length)
                ? t('Use the same number of columns in each row, up to 50.')
                : undefined;
        });
        cells.push(row.split('|').map((cell) => cell.trim()));
    } while (cells.length < 100 && (await yesNo(ui, 'Add another table row?')));
    return { cells };
}

async function fastener(ui: RecipePrompts) {
    const report = await ui.inspect(['cad', 'fasteners', '--json']);
    if (!record(report) || !record(report.standards))
        throw new Error(t('MiniCAD did not return the fastener catalogue.'));
    const standard = await pick(
        ui,
        'Fastener standard',
        Object.keys(report.standards).map((value) => ({ value, label: value })),
    );
    const sizes = rows(report.standards[standard]);
    if (!sizes.length) throw new Error(t('MiniCAD did not return fastener sizes.'));
    const size = await pick(
        ui,
        'Fastener size',
        sizes.map(({ size }) => ({ value: textValue(size), label: textValue(size) })),
    );
    const definition = sizes.find((row) => row.size === size)!;
    const lengths = Array.isArray(definition.lengths_mm) ? definition.lengths_mm.filter(Number.isFinite) : [];
    const length = lengths.length
        ? Number(
              await pick(
                  ui,
                  'Fastener length (mm)',
                  lengths.map((n) => ({
                      value: String(n),
                      label: String(n),
                  })),
              ),
          )
        : undefined;
    const [x, y] = await point(ui, 'Fastener origin (X Y in mm)');
    const representation = await pick(
        ui,
        'Fastener views',
        choices({ front: 'Front', side: 'Side', both: 'Both views' }),
    );
    return { standard, size, ...(length === undefined ? {} : { length }), x, y, representation };
}

async function actionFields(ui: RecipePrompts, op: string, drawing?: DrawingInfo): Promise<Record<string, unknown>> {
    switch (op) {
        case 'dimension': {
            const kind = await pick(
                ui,
                'Dimension type',
                choices({
                    horizontal: 'Horizontal',
                    vertical: 'Vertical',
                    aligned: 'Aligned',
                    angular: 'Angular',
                    ...(drawing ? { radius: 'Radius', diameter: 'Diameter' } : {}),
                }),
            );
            const geometry =
                kind === 'radius' || kind === 'diameter'
                    ? { select: await selectGeometry(ui, drawing!, { types: ['CIRCLE', 'ARC'] }) }
                    : { points: await points(ui, 'Measured points', kind === 'angular' ? 3 : 2) };
            const location = await point(ui, 'Dimension line location');
            const symbol = await enter(ui, 'Dimension symbol (empty for default)', () => undefined);
            const fit = await enter(ui, 'ISO tolerance grade (empty if unused)', () => undefined);
            const tolerance = fit
                ? undefined
                : await pick(
                      ui,
                      'Tolerance format',
                      choices({
                          none: 'None',
                          symmetric: 'Symmetric',
                          deviations: 'Deviations',
                          limits: 'Limits',
                      }),
                  );
            const deviations =
                tolerance && tolerance !== 'none'
                    ? await numbers(
                          ui,
                          'Upper and lower deviations',
                          2,
                          ([upper, lower]) =>
                              upper >= lower && (tolerance !== 'symmetric' || (upper >= 0 && upper === -lower)),
                      )
                    : undefined;
            return {
                kind,
                ...geometry,
                location,
                ...(symbol ? { symbol } : {}),
                ...(fit ? { fit } : {}),
                ...(deviations ? { tolerance: { format: tolerance, upper: deviations[0], lower: deviations[1] } } : {}),
            };
        }
        case 'line':
        case 'rectangle': {
            const [start, end] = await points(ui, op === 'line' ? 'Line start and end' : 'Rectangle corners', 2);
            if (op === 'line' ? !different(start, end) : !end.every((value, index) => value !== start[index])) {
                throw new Error(t('Enter two different points.'));
            }
            return { start, end };
        }
        case 'circle':
        case 'arc': {
            const center = await point(ui, 'Centre (X Y in mm)');
            const radius = await number(ui, 'Radius (mm)', positive);
            if (op === 'circle') return { center, radius };
            const [start_angle, sweep] = await numbers(
                ui,
                'Start angle and signed sweep (degrees)',
                2,
                ([, sweep]) => sweep !== 0 && Math.abs(sweep) < 360,
            );
            return { center, radius, start_angle, sweep };
        }
        case 'lwpolyline': {
            const drawn = await ui.selectPoints?.('Draw polyline vertices', 0, ui.activeFile);
            if (drawn === null) throw new RecipeCancelled();
            if (drawn && drawn.length >= 2) {
                return {
                    vertices: drawn.map(({ x, y }) => [x, y, 0]),
                    closed: await yesNo(ui, 'Close the polyline?'),
                };
            }
            const vertices = drawn?.map(({ x, y }) => [x, y, 0]) ?? [];
            while (vertices.length < 2) {
                vertices.push(await numbers(ui, 'Vertex (X Y in mm, bulge; use 0 for a straight segment)', 3));
            }
            while (await yesNo(ui, 'Add another vertex?')) {
                vertices.push(await numbers(ui, 'Vertex (X Y in mm, bulge; use 0 for a straight segment)', 3));
            }
            return { vertices, closed: await yesNo(ui, 'Close the polyline?') };
        }
        case 'layer':
            return {
                name: await enter(ui, 'Layer name'),
                color: await number(ui, 'DXF layer colour (ACI 1–255)', integer(1, 255)),
            };
        case 'fastener':
            return fastener(ui);
        case 'requirements':
        case 'table': {
            const fields = await annotation(ui, op);
            if (op === 'requirements') {
                const automatic = await yesNo(ui, 'Place requirements automatically?');
                return automatic ? fields : { ...fields, origin: await point(ui, 'Annotation origin (X Y in mm)') };
            }
            const [x, y] = await point(ui, 'Annotation origin (X Y in mm)');
            return { ...fields, x, y, height: await number(ui, 'Table text height (mm)', positive) };
        }
        case 'trim': {
            const mode = await pick(
                ui,
                'Trim mode',
                choices({ first: 'Trim the first edge', both: 'Trim both edges', segment: 'Remove a segment' }),
            );
            const picks = await edgePicks(ui, mode === 'segment' ? 1 : 2);
            if (mode === 'segment')
                return { mode, picks, cutters: await selectGeometry(ui, drawing!, { editable: true }) };
            return { mode, picks };
        }
        case 'fillet':
        case 'chamfer': {
            const picks = await edgePicks(ui, 2);
            const key = op === 'fillet' ? 'radius' : 'distance';
            return {
                picks,
                [key]: await number(ui, op === 'fillet' ? 'Fillet radius (mm)' : 'Chamfer distance (mm)', positive),
            };
        }
        default:
            break;
    }
    const types =
        op === 'text_edit'
            ? ['TEXT', 'MTEXT']
            : op === 'table_edit' || op === 'requirements_edit'
              ? ['INSERT']
              : undefined;
    const byPoint = op === 'hatch' && (await yesNo(ui, 'Pick a point inside the hatch region?'));
    const select = await selectGeometry(ui, drawing!, {
        editable: op !== 'hatch',
        types,
        closed: op === 'hatch' && !byPoint,
    });
    switch (op) {
        case 'text_edit':
            return { select, text: await enter(ui, 'Text content') };
        case 'move':
            return {
                select,
                delta: await displacement(ui),
                copy: await yesNo(ui, 'Keep the original?'),
            };
        case 'rotate':
        case 'scale': {
            const center = await point(ui, 'Centre (X Y in mm)');
            const value = await number(
                ui,
                op === 'rotate' ? 'Rotation angle (degrees)' : 'Scale factor',
                op === 'scale' ? positive : undefined,
            );
            return {
                select,
                center,
                [op === 'rotate' ? 'angle' : 'factor']: value,
                copy: await yesNo(ui, 'Keep the original?'),
            };
        }
        case 'mirror': {
            const start = await point(ui, 'Axis start (X Y in mm)');
            const end = await numbers(ui, 'Axis end (X Y in mm)', 2, (end) => different(start, end));
            return { select, axis: [start, end], copy: await yesNo(ui, 'Keep the original?') };
        }
        case 'offset':
            return {
                select,
                distance: await number(ui, 'Offset distance (mm)', positive),
                side: await pick(
                    ui,
                    'Offset side',
                    choices({ left: 'Left', right: 'Right', inside: 'Inside', outside: 'Outside' }),
                ),
                method: await pick(
                    ui,
                    'Offset method',
                    choices({ contour: 'Connected contour', curve: 'Individual curve' }),
                ),
                corner: await pick(ui, 'Offset corner', choices({ round: 'Round', cut: 'Cut' })),
                replace: !(await yesNo(ui, 'Keep the original?')),
            };
        case 'hatch':
        case 'hatch_edit': {
            const region = byPoint ? { point: await point(ui, 'Point inside region') } : {};
            const solid = await yesNo(ui, 'Use solid fill?');
            if (solid) return { select, ...region, solid };
            return {
                select,
                solid,
                ...region,
                pattern: await pick(
                    ui,
                    'Hatch pattern',
                    HATCH_PATTERNS.map((value) => ({ value, label: t(value) })),
                ),
                scale: await number(ui, 'Hatch scale', positive),
                angle: await number(ui, 'Hatch angle (degrees)'),
            };
        }
        case 'table_edit':
        case 'requirements_edit':
            return { select, ...(await annotation(ui, op === 'table_edit' ? 'table' : 'requirements')) };
        default:
            return { select };
    }
}

export async function buildCadRecipe(ui: RecipePrompts, source?: string): Promise<CadRecipe> {
    ui = { ...ui, activeFile: source };
    const drawing = source ? (await inspectDrawing(ui, source)).drawing : undefined;
    const layers = drawing?.layers.filter((layer) => !layer.locked).map(({ name }) => name) ?? ['0'];
    const actions: CadRecipe['actions'] = [];
    do {
        const available = CAD_OPERATIONS.filter(
            ({ fields, op }) =>
                drawing ||
                op === 'dimension' ||
                !fields.some(({ kind }) => ['selection', 'picks', 'corners'].includes(kind)),
        );
        const op = await pick(
            ui,
            'Add drawing action',
            available.map(({ op: value, label }) => ({ value, label: t(label) })),
        );
        const fields = await actionFields(ui, op, drawing);
        if (op === 'layer' && !layers.includes(String(fields.name))) layers.push(String(fields.name));
        const layer = CAD_MAP.get(op)?.fields.some(({ key }) => key === 'layer') ? await targetLayer(ui, layers) : '';
        actions.push({ op, ...fields, ...(layer ? { layer } : {}) });
    } while (await yesNo(ui, 'Add another drawing action?'));
    return { version: 1, actions };
}
