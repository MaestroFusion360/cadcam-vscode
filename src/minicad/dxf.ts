import { t } from '../localization';

/**
 * One DXF reader for the editor's 2D canvas. It is a viewer parser, not a
 * geometry engine: it extracts drawable entities and handles from the ASCII
 * DXF written by MiniCAD. The webview never parses DXF itself.
 */

export interface LineSegment {
    kind: 'line';
    start: [number, number];
    end: [number, number];
}

export interface ArcSegment {
    kind: 'arc';
    center: [number, number];
    radius: number;
    startAngle: number;
    endAngle: number;
    counterClockwise: boolean;
    start: [number, number];
    end: [number, number];
}

export interface EllipseSegment {
    kind: 'ellipse';
    center: [number, number];
    u: [number, number];
    v: [number, number];
    startAngle: number;
    endAngle: number;
    counterClockwise: boolean;
    start: [number, number];
    end: [number, number];
}

export type Segment = LineSegment | ArcSegment | EllipseSegment;

export interface DxfEntity {
    handle: string;
    type: string;
    layer: string;
    segments: Segment[];
    closed?: boolean;
    text?: { value: string; insert: [number, number]; height: number; rotation: number };
    insert?: [number, number];
    block?: string;
    exploded?: boolean;
    scale?: [number, number, number];
    rotation?: number;
    bounds?: [number, number, number, number];
}

export interface DxfDrawing {
    entities: DxfEntity[];
    layers: { name: string }[];
    bounds?: [number, number, number, number];
    warnings: string[];
}

type Pair = [number, string];

function pairsOf(text: string): Pair[] {
    // Tolerate a UTF-8 BOM and comment lines. Empty group values (for example
    // the xref path in a BLOCK header) are significant and must be preserved.
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    const pairs: Pair[] = [];
    let index = 0;
    while (index < lines.length) {
        const codeLine = lines[index++].trim();
        if (!codeLine || codeLine.startsWith(';')) continue;
        const code = Number(codeLine);
        if (!Number.isInteger(code)) continue;
        pairs.push([code, (lines[index++] ?? '').trim()]);
    }
    return pairs;
}

function first(pairs: Pair[], code: number): string | undefined {
    return pairs.find(([key]) => key === code)?.[1];
}

function all(pairs: Pair[], code: number): string[] {
    return pairs.filter(([key]) => key === code).map(([, value]) => value);
}

function num(pairs: Pair[], code: number): number | undefined {
    const value = Number(first(pairs, code));
    return Number.isFinite(value) ? value : undefined;
}

function point(pairs: Pair[], x: number, y: number): [number, number] | undefined {
    const px = num(pairs, x);
    const py = num(pairs, y);
    return px === undefined || py === undefined ? undefined : [px, py];
}

function normal(degrees: number) {
    let value = degrees % 360;
    if (value < 0) value += 360;
    return value;
}

export function bulgeSegment(start: [number, number], end: [number, number], bulge: number): Segment {
    if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-12) return { kind: 'line', start, end };
    const theta = 4 * Math.atan(bulge);
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-12) return { kind: 'line', start, end };
    const mid: [number, number] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
    const left: [number, number] = [-dy / chord, dx / chord];
    const offset = chord / (2 * Math.tan(theta / 2));
    const center: [number, number] = [mid[0] + left[0] * offset, mid[1] + left[1] * offset];
    const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
    return {
        kind: 'arc',
        center,
        radius,
        startAngle: normal((Math.atan2(start[1] - center[1], start[0] - center[0]) * 180) / Math.PI),
        endAngle: normal((Math.atan2(end[1] - center[1], end[0] - center[0]) * 180) / Math.PI),
        counterClockwise: theta > 0,
        start,
        end,
    };
}

function boundsOf(entity: DxfEntity): [number, number, number, number] | undefined {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const add = ([x, y]: [number, number]) => {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    };
    for (const segment of entity.segments) {
        add(segment.start);
        add(segment.end);
        if (segment.kind === 'arc') {
            const start = normal(segment.startAngle);
            const end = normal(segment.endAngle);
            const full = Math.abs(segment.endAngle - segment.startAngle) >= 360 - 1e-9;
            const inside = (angle: number) => {
                if (full) return true;
                const current = normal(angle);
                return segment.counterClockwise
                    ? normal(current - start) <= normal(end - start) + 1e-6
                    : normal(start - current) <= normal(start - end) + 1e-6;
            };
            for (const angle of [0, 90, 180, 270]) {
                if (!inside(angle)) continue;
                const radians = (angle * Math.PI) / 180;
                add([
                    segment.center[0] + segment.radius * Math.cos(radians),
                    segment.center[1] + segment.radius * Math.sin(radians),
                ]);
            }
        } else if (segment.kind === 'ellipse') {
            const full = Math.abs(segment.endAngle - segment.startAngle) >= 360 - 1e-9;
            const inside = (angle: number) => {
                if (full) return true;
                const start = normal(segment.startAngle);
                const end = normal(segment.endAngle);
                const current = normal(angle);
                return segment.counterClockwise
                    ? normal(current - start) <= normal(end - start) + 1e-6
                    : normal(start - current) <= normal(start - end) + 1e-6;
            };
            const angles = [];
            if (Math.abs(segment.u[0]) > 1e-12 || Math.abs(segment.v[0]) > 1e-12) {
                const base = (Math.atan2(segment.v[0], segment.u[0]) * 180) / Math.PI;
                angles.push(base, base + 180);
            }
            if (Math.abs(segment.u[1]) > 1e-12 || Math.abs(segment.v[1]) > 1e-12) {
                const base = (Math.atan2(segment.v[1], segment.u[1]) * 180) / Math.PI;
                angles.push(base, base + 180);
            }
            for (const angle of angles) {
                if (!inside(angle)) continue;
                const radians = (angle * Math.PI) / 180;
                add([
                    segment.center[0] + segment.u[0] * Math.cos(radians) + segment.v[0] * Math.sin(radians),
                    segment.center[1] + segment.u[1] * Math.cos(radians) + segment.v[1] * Math.sin(radians),
                ]);
            }
        }
    }
    if (entity.text) add(entity.text.insert);
    if (entity.insert) add(entity.insert);
    if (!Number.isFinite(minX)) return undefined;
    return [minX, minY, maxX, maxY];
}

function withBounds(entity: DxfEntity): DxfEntity {
    const bounds = boundsOf(entity);
    return bounds ? { ...entity, bounds } : entity;
}

function makeEntity(type: string, pairs: Pair[]): DxfEntity | undefined {
    const handle = (first(pairs, 5) ?? '').toUpperCase();
    const layerName = first(pairs, 8) || '0';
    if (!handle) return undefined;
    if (type === 'LINE') {
        const start = point(pairs, 10, 20);
        const end = point(pairs, 11, 21);
        return start && end
            ? withBounds({ handle, type, layer: layerName, segments: [{ kind: 'line', start, end }] })
            : undefined;
    }
    if (type === 'CIRCLE') {
        const center = point(pairs, 10, 20);
        const radius = num(pairs, 40);
        if (!center || radius === undefined || radius <= 0) return undefined;
        return withBounds({
            handle,
            type,
            layer: layerName,
            closed: true,
            segments: [
                {
                    kind: 'arc',
                    center,
                    radius,
                    startAngle: 0,
                    endAngle: 360,
                    counterClockwise: true,
                    start: [center[0] + radius, center[1]],
                    end: [center[0] + radius, center[1]],
                },
            ],
        });
    }
    if (type === 'ARC') {
        const center = point(pairs, 10, 20);
        const radius = num(pairs, 40);
        const startAngle = num(pairs, 50);
        const endAngle = num(pairs, 51);
        if (!center || radius === undefined || radius <= 0 || startAngle === undefined || endAngle === undefined)
            return undefined;
        const at = (degrees: number): [number, number] => [
            center[0] + radius * Math.cos((degrees * Math.PI) / 180),
            center[1] + radius * Math.sin((degrees * Math.PI) / 180),
        ];
        return withBounds({
            handle,
            type,
            layer: layerName,
            segments: [
                {
                    kind: 'arc',
                    center,
                    radius,
                    startAngle: normal(startAngle),
                    endAngle: normal(endAngle),
                    counterClockwise: true,
                    start: at(startAngle),
                    end: at(endAngle),
                },
            ],
        });
    }
    if (type === 'ELLIPSE') {
        // DXF ellipse parameters are radians in the plane of the entity.
        const center = point(pairs, 10, 20);
        const u = point(pairs, 11, 21);
        const ratio = num(pairs, 40);
        const start = num(pairs, 41);
        const end = num(pairs, 42);
        const normalZ = num(pairs, 230) ?? 1;
        if (
            !center ||
            !u ||
            Math.hypot(...u) < 1e-12 ||
            ratio === undefined ||
            ratio <= 0 ||
            ratio > 1 ||
            start === undefined ||
            end === undefined ||
            Math.abs(num(pairs, 31) ?? 0) > 1e-9 ||
            Math.abs(num(pairs, 210) ?? 0) > 1e-9 ||
            Math.abs(num(pairs, 220) ?? 0) > 1e-9 ||
            Math.abs(Math.abs(normalZ) - 1) > 1e-9
        )
            return undefined;
        const sign = Math.sign(normalZ);
        const v: [number, number] = [-u[1] * ratio * sign, u[0] * ratio * sign];
        const at = (angle: number): [number, number] => [
            center[0] + u[0] * Math.cos(angle) + v[0] * Math.sin(angle),
            center[1] + u[1] * Math.cos(angle) + v[1] * Math.sin(angle),
        ];
        const full = Math.abs(end - start) >= 2 * Math.PI - 1e-9;
        return withBounds({
            handle,
            type,
            layer: layerName,
            closed: full,
            segments: [
                {
                    kind: 'ellipse',
                    center,
                    u,
                    v,
                    startAngle: (start * 180) / Math.PI,
                    endAngle: (end * 180) / Math.PI,
                    counterClockwise: true,
                    start: at(start),
                    end: at(end),
                },
            ],
        });
    }
    if (type === 'LWPOLYLINE') {
        const vertices: { point: [number, number]; bulge: number }[] = [];
        let current: { point: [number, number]; bulge: number } | undefined;
        for (const [code, raw] of pairs) {
            if (code === 10) {
                current = { point: [Number(raw), 0], bulge: 0 };
                vertices.push(current);
            } else if (code === 20 && current) current.point[1] = Number(raw);
            else if (code === 42 && current) current.bulge = Number(raw);
        }
        if (vertices.length < 2) return undefined;
        const closed = ((num(pairs, 70) ?? 0) & 1) === 1;
        const segments: Segment[] = [];
        for (let index = 0; index < vertices.length - (closed ? 0 : 1); index += 1) {
            const from = vertices[index];
            const to = vertices[(index + 1) % vertices.length];
            segments.push(bulgeSegment(from.point, to.point, from.bulge));
        }
        return withBounds({ handle, type, layer: layerName, closed, segments });
    }
    if (type === 'TEXT' || type === 'MTEXT') {
        const insert = point(pairs, 10, 20);
        if (!insert) return undefined;
        const value = (type === 'MTEXT' ? [...all(pairs, 3), first(pairs, 1) ?? ''].join('') : (first(pairs, 1) ?? ''))
            .replace(/\\P/gi, '\n')
            .replace(/\\[A-Za-z][^;]*;/g, '')
            .replace(/[{}]/g, '')
            .trim();
        return withBounds({
            handle,
            type,
            layer: layerName,
            segments: [],
            text: { value, insert, height: num(pairs, 40) ?? 2.5, rotation: num(pairs, 50) ?? 0 },
        });
    }
    if (type === 'INSERT') {
        const insert = point(pairs, 10, 20);
        if (!insert) return undefined;
        const block = first(pairs, 2);
        const scale: [number, number, number] = [num(pairs, 41) ?? 1, num(pairs, 42) ?? 1, num(pairs, 43) ?? 1];
        return withBounds({
            handle,
            type,
            layer: layerName,
            segments: [],
            insert,
            ...(block ? { block } : {}),
            scale,
            rotation: num(pairs, 50) ?? 0,
        });
    }
    return undefined;
}

export function parseDxf(text: string): DxfDrawing {
    if (!text.trim()) throw new Error(t('The drawing file is empty.'));
    if (/^AutoCAD Binary DXF/i.test(text.slice(0, 40)))
        throw new Error(t('Binary DXF is not supported by the canvas.'));
    const pairs = pairsOf(text);
    const entities: DxfEntity[] = [];
    const warnings = new Set<string>();
    const layers = new Set<string>();
    const blocks = new Map<string, { base: [number, number]; entities: DxfEntity[] }>();
    let section = '';
    let current: { type: string; pairs: Pair[] } | undefined;
    let table: { type: string; pairs: Pair[] } | undefined;
    let polyline: { header: Pair[]; vertices: { point: [number, number]; bulge: number }[] } | undefined;

    const finishPolyline = () => {
        if (!polyline) return;
        const vertices = polyline.vertices;
        if (vertices.length >= 2) {
            const handle = (first(polyline.header, 5) ?? `POLY${entities.length + 1}`).toUpperCase();
            const layer = first(polyline.header, 8) || '0';
            const closed = ((num(polyline.header, 70) ?? 0) & 1) === 1;
            const segments: Segment[] = [];
            for (let index = 0; index < vertices.length - (closed ? 0 : 1); index += 1) {
                const from = vertices[index];
                const to = vertices[(index + 1) % vertices.length];
                segments.push(bulgeSegment(from.point, to.point, from.bulge));
            }
            entities.push(withBounds({ handle, type: 'POLYLINE', layer, closed, segments }));
            layers.add(layer);
        }
        polyline = undefined;
    };

    const finishTable = () => {
        if (table && table.type === 'LAYER') {
            const name = first(table.pairs, 2);
            if (name) layers.add(name);
        }
        table = undefined;
    };

    const finish = () => {
        if (!current) return;
        if (current.type === 'POLYLINE') {
            finishPolyline();
            const flags = num(current.pairs, 70) ?? 0;
            if ((flags & (8 | 16 | 64)) !== 0) {
                warnings.add('POLYLINE (3D)');
                current = undefined;
                return;
            }
            polyline = { header: current.pairs, vertices: [] };
            current = undefined;
            return;
        }
        if (current.type === 'VERTEX') {
            if (polyline) {
                const position = point(current.pairs, 10, 20);
                if (position) polyline.vertices.push({ point: position, bulge: num(current.pairs, 42) ?? 0 });
            }
            current = undefined;
            return;
        }
        if (current.type === 'SEQEND') {
            finishPolyline();
            current = undefined;
            return;
        }
        if (current.type !== 'LAYER' && current.type !== 'TABLE' && current.type !== 'ENDTAB') {
            const entity = makeEntity(current.type, current.pairs);
            if (entity) {
                entities.push(entity);
                layers.add(entity.layer);
            } else if (!['SECTION', 'ENDSEC', 'EOF'].includes(current.type)) {
                warnings.add(current.type);
            }
        }
        current = undefined;
    };

    for (const [code, value] of pairs) {
        if (code === 0 && value === 'SECTION') {
            finish();
            finishPolyline();
            finishTable();
            section = 'PENDING';
            continue;
        }
        if (code === 2 && section === 'PENDING') {
            section = value;
            continue;
        }
        if (code === 0 && value === 'ENDSEC') {
            finish();
            finishPolyline();
            finishTable();
            section = '';
            continue;
        }
        if (section === 'TABLES') {
            if (code === 0) {
                finishTable();
                table = { type: value, pairs: [] };
            } else if (table) {
                table.pairs.push([code, value]);
            }
            continue;
        }
        if (code === 0 && section === 'ENTITIES') {
            finish();
            current = { type: value, pairs: [] };
            continue;
        }
        if (code === 0 && section !== 'ENTITIES') {
            finish();
            continue;
        }
        if (current) current.pairs.push([code, value]);
    }
    finish();
    finishPolyline();
    finishTable();
    for (let index = 0; index < pairs.length; index += 1) {
        const [code, value] = pairs[index];
        if (code !== 0 || value !== 'BLOCK') continue;
        let cursor = index + 1;
        const header: Pair[] = [];
        while (cursor < pairs.length && pairs[cursor][0] !== 0) header.push(pairs[cursor++]);
        const blockEntities: DxfEntity[] = [];
        while (cursor < pairs.length && !(pairs[cursor][0] === 0 && pairs[cursor][1] === 'ENDBLK')) {
            if (pairs[cursor][0] === 0) {
                const type = pairs[cursor][1];
                cursor += 1;
                const entityPairs: Pair[] = [];
                while (cursor < pairs.length && pairs[cursor][0] !== 0) entityPairs.push(pairs[cursor++]);
                if (type === 'POLYLINE') {
                    const flags = num(entityPairs, 70) ?? 0;
                    if ((flags & (8 | 16 | 64)) !== 0) {
                        warnings.add('POLYLINE (3D)');
                        while (cursor < pairs.length) {
                            if (pairs[cursor][0] !== 0) {
                                cursor += 1;
                                continue;
                            }
                            const kind = pairs[cursor][1];
                            cursor += 1;
                            if (kind === 'SEQEND') break;
                            while (cursor < pairs.length && pairs[cursor][0] !== 0) cursor += 1;
                        }
                        continue;
                    }
                    const vertices: { point: [number, number]; bulge: number }[] = [];
                    while (cursor < pairs.length) {
                        if (pairs[cursor][0] !== 0) {
                            cursor += 1;
                            continue;
                        }
                        const kind = pairs[cursor][1];
                        if (kind === 'SEQEND') {
                            cursor += 1;
                            break;
                        }
                        if (kind !== 'VERTEX') break;
                        cursor += 1;
                        const vertexPairs: Pair[] = [];
                        while (cursor < pairs.length && pairs[cursor][0] !== 0) vertexPairs.push(pairs[cursor++]);
                        const position = point(vertexPairs, 10, 20);
                        if (position) vertices.push({ point: position, bulge: num(vertexPairs, 42) ?? 0 });
                    }
                    if (vertices.length >= 2) {
                        const handle = (first(entityPairs, 5) ?? `POLY${blockEntities.length + 1}`).toUpperCase();
                        const layer = first(entityPairs, 8) || '0';
                        const closed = ((num(entityPairs, 70) ?? 0) & 1) === 1;
                        const segments: Segment[] = [];
                        for (let vertex = 0; vertex < vertices.length - (closed ? 0 : 1); vertex += 1) {
                            const from = vertices[vertex];
                            const to = vertices[(vertex + 1) % vertices.length];
                            segments.push(bulgeSegment(from.point, to.point, from.bulge));
                        }
                        blockEntities.push(withBounds({ handle, type: 'POLYLINE', layer, closed, segments }));
                    }
                    continue;
                }
                if (type === 'VERTEX' || type === 'SEQEND') continue;
                const entity = makeEntity(type, entityPairs);
                if (entity) blockEntities.push(entity);
            } else {
                cursor += 1;
            }
        }
        const name = first(header, 2);
        if (name && !name.startsWith('*')) {
            blocks.set(name, { base: point(header, 10, 20) ?? [0, 0], entities: blockEntities });
        }
        index = cursor;
    }

    interface Matrix {
        a: number;
        b: number;
        c: number;
        d: number;
        e: number;
        f: number;
    }

    const identity: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const multiply = (left: Matrix, right: Matrix): Matrix => ({
        a: left.a * right.a + left.c * right.b,
        b: left.b * right.a + left.d * right.b,
        c: left.a * right.c + left.c * right.d,
        d: left.b * right.c + left.d * right.d,
        e: left.a * right.e + left.c * right.f + left.e,
        f: left.b * right.e + left.d * right.f + left.f,
    });
    const apply = (matrix: Matrix, value: [number, number]): [number, number] => [
        matrix.a * value[0] + matrix.c * value[1] + matrix.e,
        matrix.b * value[0] + matrix.d * value[1] + matrix.f,
    ];
    const localMatrix = (
        insert: [number, number],
        scale: [number, number],
        rotation: number,
        base: [number, number],
    ): Matrix => {
        const radians = (rotation * Math.PI) / 180;
        const cos = Math.cos(radians);
        const sin = Math.sin(radians);
        const a = cos * scale[0];
        const b = sin * scale[0];
        const c = -sin * scale[1];
        const d = cos * scale[1];
        return {
            a,
            b,
            c,
            d,
            e: insert[0] - (a * base[0] + c * base[1]),
            f: insert[1] - (b * base[0] + d * base[1]),
        };
    };

    const placeEntity = (
        entity: DxfEntity,
        matrix: Matrix,
        handle: string,
        layerName: string,
        exploded: boolean,
    ): DxfEntity | undefined => {
        if (entity.type === 'INSERT') return undefined;
        const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
        const segments: Segment[] = entity.segments.map((segment) => {
            if (segment.kind === 'line') {
                return { ...segment, start: apply(matrix, segment.start), end: apply(matrix, segment.end) };
            }
            const center = apply(matrix, segment.center);
            const start = apply(matrix, segment.start);
            const end = apply(matrix, segment.end);
            const vector = (value: [number, number]): [number, number] => [
                matrix.a * value[0] + matrix.c * value[1],
                matrix.b * value[0] + matrix.d * value[1],
            ];
            const u = vector(segment.kind === 'ellipse' ? segment.u : ([segment.radius, 0] as [number, number]));
            const v = vector(segment.kind === 'ellipse' ? segment.v : ([0, segment.radius] as [number, number]));
            // The ellipse parameter direction is independent of the handedness of its basis.
            const reversed = u[0] * v[1] - u[1] * v[0] < 0;
            const full = Math.abs(segment.endAngle - segment.startAngle) >= 360 - 1e-9;
            const uLength = Math.hypot(u[0], u[1]);
            const vLength = Math.hypot(v[0], v[1]);
            const dot = u[0] * v[0] + u[1] * v[1];
            const similar =
                uLength > 1e-12 &&
                Math.abs(uLength - vLength) <= Math.max(uLength, vLength) * 1e-9 &&
                Math.abs(dot) <= Math.max(1, uLength * vLength) * 1e-9;
            if (similar) {
                const startAngle = (Math.atan2(start[1] - center[1], start[0] - center[0]) * 180) / Math.PI;
                return {
                    kind: 'arc',
                    center,
                    radius: (uLength + vLength) / 2,
                    startAngle,
                    endAngle: full
                        ? startAngle + 360
                        : (Math.atan2(end[1] - center[1], end[0] - center[0]) * 180) / Math.PI,
                    counterClockwise: reversed ? !segment.counterClockwise : segment.counterClockwise,
                    start,
                    end,
                };
            }
            return {
                kind: 'ellipse',
                center,
                u,
                v,
                startAngle: segment.startAngle,
                endAngle: segment.endAngle,
                counterClockwise: segment.counterClockwise,
                start,
                end,
            };
        });
        return withBounds({
            ...entity,
            handle,
            layer: layerName,
            segments,
            ...(exploded ? { exploded: true } : {}),
            ...(entity.text
                ? {
                      text: {
                          ...entity.text,
                          insert: apply(matrix, entity.text.insert),
                          height: entity.text.height * Math.sqrt(Math.abs(determinant)),
                          rotation: entity.text.rotation + (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI,
                      },
                  }
                : {}),
            ...(entity.insert ? { insert: apply(matrix, entity.insert) } : {}),
        });
    };

    const expanded: DxfEntity[] = [];
    const expand = (
        entity: DxfEntity,
        matrix: Matrix,
        handle: string,
        layerName: string,
        exploded: boolean,
        depth: number,
    ) => {
        if (depth > 12) return;
        if (entity.type === 'INSERT') {
            const definition = entity.block ? blocks.get(entity.block) : undefined;
            if (!definition) return;
            const local = localMatrix(
                entity.insert ?? [0, 0],
                [entity.scale?.[0] ?? 1, entity.scale?.[1] ?? 1],
                entity.rotation ?? 0,
                definition.base,
            );
            const child = multiply(matrix, local);
            const childHandle = handle || entity.handle;
            const childLayer = entity.layer === '0' ? layerName : entity.layer;
            for (const childEntity of definition.entities) {
                expand(childEntity, child, childHandle, childLayer, true, depth + 1);
            }
            return;
        }
        const placed = placeEntity(
            entity,
            matrix,
            handle || entity.handle,
            entity.layer === '0' ? layerName : entity.layer,
            exploded,
        );
        if (placed) {
            expanded.push(placed);
            layers.add(placed.layer);
        }
    };

    for (const entity of entities) {
        if (entity.type === 'INSERT') {
            expand(entity, identity, entity.handle, entity.layer, true, 0);
        } else {
            expand(entity, identity, entity.handle, '0', false, 0);
        }
    }

    const drawable = expanded.filter((entity) => entity.segments.length || entity.text || entity.insert);
    const bounds = drawable.reduce<[number, number, number, number] | undefined>((accumulator, entity) => {
        if (!entity.bounds) return accumulator;
        return accumulator
            ? [
                  Math.min(accumulator[0], entity.bounds[0]),
                  Math.min(accumulator[1], entity.bounds[1]),
                  Math.max(accumulator[2], entity.bounds[2]),
                  Math.max(accumulator[3], entity.bounds[3]),
              ]
            : [...entity.bounds];
    }, undefined);
    return { entities: drawable, layers: [...layers].map((name) => ({ name })), bounds, warnings: [...warnings] };
}
