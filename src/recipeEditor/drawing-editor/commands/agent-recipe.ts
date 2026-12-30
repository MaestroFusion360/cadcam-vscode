import { Geometry as G } from '../geometry/geometry.js';
import { dimensionDefaults, dimensionParts, dimensionTolerance } from '../geometry/dimension.js';
import { lookupFit } from '../geometry/fits.js';
import { defaultDrawingFont } from '../geometry/font-programs.js';
import { DEFAULT_LAYER } from '../document/document-store.js';
import { aciColor } from '../geometry/aci-colors.js';
import { L } from '../i18n.js';
import { hatchRegion } from '../geometry/hatch-region.js';
import { hatchPatterns, patternFamilies } from '../geometry/hatch-patterns.js';
import { closedLoops } from '../document/closed-loops.js';
import { axisType } from '../geometry/centerlines.js';
import { woodArcs } from '../geometry/hatch-wood.js';
import type { Point2 } from '../../types.js';
import type { DimensionShape, DrawingStore, EntityGeometry, Shape } from '../types.js';

/** @param {unknown} value @returns {Point2} */
function point(value: unknown): Point2 {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite))
        throw Error(L('Coordinates must be finite'));
    return [value[0], value[1]];
}

/** @param {unknown} value @returns {number} */
function number(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw Error(L('Enter a valid number'));
    return value;
}

/** @param {Record<string, unknown>} action @param {DrawingStore} store @param {EntityGeometry} entities */
function dimension(action: Record<string, unknown>, store: DrawingStore, entities: EntityGeometry) {
    const dim = action.kind;
    const p = point(action.location);
    const radial = dim === 'radius' || dim === 'diameter';
    /** @type {Point2} */ let a: Point2;
    /** @type {Point2} */ let b: Point2;
    /** @type {Point2 | undefined} */ let center: Point2 | undefined;
    /** @type {DimensionShape['sources']} */ let sources: DimensionShape['sources'];
    if (radial) {
        const select = action.select as { types?: string[]; layers?: string[]; handles?: string[] };
        if (!select || select.handles) throw Error(L('Select a circle or arc first'));
        const matches = store
            .entities()
            .filter(
                (entity) =>
                    (!select.layers || select.layers.includes(entity.layer)) &&
                    (!select.types || select.types.includes(entity.kind.toUpperCase())) &&
                    (entity.kind === 'circle' || entity.kind === 'arc' || entity.kind === 'polyline'),
            );
        if (matches.length !== 1) throw Error(L('Select a circle or arc first'));
        const source = matches[0];
        const index = Number(action.source_index ?? 0);
        const segment = entities.segments(source)[index];
        if (!segment?.bulge) throw Error(L('Select a circle or arc first'));
        const geometry = G.arc_from_bulge(segment.start, segment.end, segment.bulge);
        a = [geometry.center[0], geometry.center[1]];
        if (G.dist(a, p) <= G.TOL) throw Error(L('Place the dimension away from the center or vertex'));
        b = G.add(a, G.mul(G.unit(G.sub(p, a)), geometry.radius));
        sources = [{ id: source.id, index }];
    } else {
        const points = action.points as unknown[];
        if (dim === 'angular') {
            center = point(points[0]);
            a = point(points[1]);
            b = point(points[2]);
            if (G.cross(G.sub(a, center), G.sub(b, center)) < 0) [a, b] = [b, a];
        } else {
            a = point(points[0]);
            b = point(points[1]);
        }
    }
    const entity = {
        ...dimensionDefaults,
        kind: 'dimension',
        dim,
        a,
        b,
        p,
        ...(center ? { center } : {}),
        ...(sources ? { sources } : {}),
        height: action.height ?? dimensionDefaults.height,
        arrowSize: action.arrow_size ?? dimensionDefaults.arrowSize,
        arrowWidth: Number(action.arrow_size ?? dimensionDefaults.arrowSize) / 3,
        annotation: {
            automatic: true,
            symbol_explicit: true,
            symbol: action.symbol ?? (dim === 'diameter' ? '%%c' : dim === 'radius' ? 'R' : ''),
            ...(dim === 'angular' ? { unit: '\u00b0' } : {}),
            placement: action.placement ?? 'auto',
            gostFont: defaultDrawingFont(),
            show_fit: action.show_fit !== false,
        },
    } as DimensionShape;
    const measured = dimensionParts(entity).measured;
    if (!(measured > 0) || !Number.isFinite(measured)) throw Error(L('Dimension must have a nonzero measured length'));
    if (typeof action.fit === 'string' && action.fit) {
        const fit = lookupFit(Math.round(measured * 1e9) / 1e9, action.fit);
        if (!fit || dim === 'angular') throw Error(L('Select a size between 0 and 500 mm for a fit'));
        entity.annotation = { ...entity.annotation, fit: action.fit };
        entity.tolerance = dimensionTolerance(
            action.fit.toLowerCase().startsWith('js') ? 'symmetric' : 'deviations',
            fit.upper,
            fit.lower,
        );
    } else if (action.tolerance) {
        const tolerance = action.tolerance as { format: string; upper: number; lower?: number };
        entity.tolerance = dimensionTolerance(tolerance.format, tolerance.upper, tolerance.lower ?? -tolerance.upper);
    }
    return entity;
}

/** The agent uses the same editable store, geometry and dimension renderer as manual tools.
 * @param {Record<string, unknown>} action @param {DrawingStore} store @param {EntityGeometry} entities
 */
export function applyAgentAction(action: Record<string, unknown>, store: DrawingStore, entities: EntityGeometry) {
    const layer = String(action.layer ?? '0');
    if (action.op === 'layer') {
        store.change(() => {
            const name = String(action.name);
            if (!name || /[<>/\\":;?*|=]/.test(name)) throw Error(L('Invalid layer'));
            const previous = store.document.layers[name] ?? DEFAULT_LAYER;
            store.document.layers[name] = {
                ...previous,
                ...(action.color === undefined ? {} : { color: aciColor(number(action.color)) }),
                ...(action.visible === undefined ? {} : { visible: Boolean(action.visible) }),
                ...(action.locked === undefined ? {} : { locked: Boolean(action.locked) }),
            };
        }, []);
        return { op: action.op, layer: action.name };
    }
    if (!Object.hasOwn(store.document.layers, layer) || store.document.layers[layer].locked)
        throw Error(L('Layer is locked'));
    /** @type {Shape} */ let shape: Shape;
    switch (action.op) {
        case 'line':
            shape = entities.fromSpec(['LINE', [point(action.start), point(action.end)]]);
            break;
        case 'centerline': {
            const start = point(action.start),
                end = point(action.end);
            shape = { ...entities.segmentEntity(new G.Segment(start, end)), centerline: axisType(G.dist(start, end)) };
            break;
        }
        case 'hatch': {
            const selection = (action.select ?? {}) as { layers?: string[]; types?: string[]; handles?: string[] };
            if (selection.handles) throw Error(L('Select a closed contour first'));
            const selected = store
                .entities()
                .filter(
                    (entity) =>
                        store.visible(entity) &&
                        entity.vertices &&
                        (!selection.layers || selection.layers.includes(entity.layer)) &&
                        (!selection.types ||
                            selection.types.includes(entity.kind.toUpperCase()) ||
                            (selection.types.includes('LWPOLYLINE') &&
                                ['rectangle', 'polyline'].includes(entity.kind))),
                );
            const loops =
                action.point !== undefined
                    ? hatchRegion(selected.flatMap(entities.segments), point(action.point))
                    : selected.filter((e) => e.closed).map(entities.contour);
            const pattern = String(action.pattern ?? 'gost_metal');
            const scale = Number(action.scale ?? 1);
            const angle = G.radians(Number(action.angle ?? 0));
            if (!Object.hasOwn(hatchPatterns, pattern))
                throw Error(L('Choose a supported pattern, a positive scale and a finite angle'));
            shape = {
                kind: 'hatch',
                loops: closedLoops(loops.map((loop) => entities.contourEntity(loop))),
                pattern,
                patternScale: scale,
                angle,
                solid: action.solid === true,
                spacing: 5 * scale,
            };
            if (!shape.solid) {
                if (pattern === 'gost_wood') woodArcs(shape);
                else shape.patternLines = patternFamilies(pattern, scale, angle);
            }
            break;
        }
        case 'circle':
            shape = entities.makeCircle(point(action.center), number(action.radius));
            break;
        case 'arc':
            shape = entities.makeArc(
                point(action.center),
                number(action.radius),
                G.radians(number(action.start_angle)),
                G.radians(number(action.sweep)),
            );
            break;
        case 'rectangle': {
            const a = point(action.start),
                b = point(action.end);
            const vertices = G.rectangle_vertices(a, b[0] - a[0], b[1] - a[1]).map((p) => [...p, 0]);
            shape = entities.contourEntity(new G.Contour(vertices, true), 'rectangle');
            break;
        }
        case 'lwpolyline': {
            const raw = action.vertices as number[][];
            const vertices = Array.isArray(raw)
                ? raw.map((vertex) => (Array.isArray(vertex) && vertex.length === 2 ? [...vertex, 0] : vertex))
                : raw;
            shape = entities.contourEntity(new G.Contour(vertices, Boolean(action.closed)));
            break;
        }
        case 'dimension':
            shape = dimension(action, store, entities);
            break;
        default:
            throw Error('Unsupported live drawing action: ' + String(action.op));
    }
    store.change(() => store.put(shape, layer), []);
    if (shape.kind === 'dimension') {
        const parts = dimensionParts(shape);
        return {
            op: action.op,
            dimension: {
                kind: shape.dim,
                // Circle and arc measurements can arrive with binary floating-point
                // noise (50 becomes 49.99999999999999); keep the agent report stable.
                measured: Math.round(parts.measured * 1e9) / 1e9,
                text: parts.text.text,
                font: parts.text.gostFont,
                tolerance: shape.tolerance,
            },
        };
    }
    return { op: action.op };
}
